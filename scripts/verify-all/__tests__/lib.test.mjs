import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { STAGES, selectStages, parseCounts, renderTable, renderMarkdown, overall, envFor } from '../lib.mjs';

const ids = (stages) => stages.map((s) => s.id);

describe('selectStages', () => {
  test('by default runs the checks that need nothing but the code, and none of the slow or live ones', () => {
    const chosen = ids(selectStages({}));
    for (const id of ['lint', 'typecheck-server', 'typecheck-client', 'server-unit', 'server-integration', 'server-security', 'server-contract', 'client', 'scripts', 'audit']) {
      assert.ok(chosen.includes(id), `${id} should run by default`);
    }
    for (const id of ['build', 'e2e', 'rbac-live']) assert.ok(!chosen.includes(id), `${id} needs a flag`);
  });

  test('--fast keeps the quick checks only (no database suites, no audit)', () => {
    const chosen = ids(selectStages({ fast: true }));
    assert.ok(chosen.includes('lint') && chosen.includes('server-unit') && chosen.includes('client'));
    assert.ok(!chosen.includes('server-integration') && !chosen.includes('audit') && !chosen.includes('server-security'));
  });

  test('the flags add the build, the browser tests and the live probe', () => {
    const chosen = ids(selectStages({ withBuild: true, withE2e: true, withLive: true }));
    for (const id of ['build', 'e2e', 'rbac-live']) assert.ok(chosen.includes(id));
  });

  test('--only picks exactly the named stages, in the usual order; --skip removes some', () => {
    assert.deepEqual(ids(selectStages({ only: ['client', 'lint'] })), ['lint', 'client']);
    assert.ok(!ids(selectStages({ skip: ['audit'] })).includes('audit'));
  });

  test('an unknown stage name is an error that lists the valid ones', () => {
    assert.throws(() => selectStages({ only: ['nope'] }), /unknown stage "nope".*lint/s);
    assert.throws(() => selectStages({ skip: ['nope'] }), /unknown stage "nope"/);
  });

  test('every stage has an id, a title and a command, and ids are unique', () => {
    assert.equal(new Set(ids(STAGES)).size, STAGES.length);
    for (const s of STAGES) assert.ok(s.id && s.title && s.command, JSON.stringify(s));
  });

  test('the build runs before the browser tests and the live probe, which need the built stack', () => {
    const order = ids(STAGES);
    assert.ok(order.indexOf('build') < order.indexOf('e2e'));
    assert.ok(order.indexOf('lint') < order.indexOf('server-unit'));
  });
});

describe('parseCounts', () => {
  test('reads jest', () => {
    assert.equal(parseCounts('Test Suites: 135 passed, 135 total\nTests:       4730 passed, 4730 total\n'), '4730 tests');
    assert.equal(parseCounts('Tests:       2 failed, 4728 passed, 4730 total'), '2 failed, 4728 passed');
  });
  test('reads vitest', () => {
    assert.equal(parseCounts(' Test Files  132 passed (132)\n      Tests  1585 passed (1585)\n'), '1585 tests');
    assert.equal(parseCounts('      Tests  1 failed | 1584 passed (1585)'), '1 failed, 1584 passed');
  });
  test('reads node:test and playwright', () => {
    assert.equal(parseCounts('ℹ tests 153\nℹ suites 17\nℹ pass 152\nℹ fail 0\nℹ skipped 1\n'), '152 passed, 1 skipped');
    assert.equal(parseCounts('  38 passed (30.8s)'), '38 passed');
  });
  test('strips colour codes and returns an empty string when nothing matches', () => {
    assert.equal(parseCounts('\u001b[32mTests:       5 passed, 5 total\u001b[0m'), '5 tests');
    assert.equal(parseCounts('nothing to see'), '');
  });
});

describe('envFor: a check only sees the credentials it needs', () => {
  const env = { PATH: '/bin', RBAC_ADMIN_PASSWORD: 'a', RBAC_MEMBER_PASSWORD: 'b', RBAC_ADMIN_EMAIL: 'x@y.test', E2E_ADMIN_PASSWORD: 'c', E2E_ADMIN_EMAIL: 'z@y.test', E2E_BASE_URL: 'http://web' };

  test('the live probe gets the RBAC_ variables and nothing of the browser tests', () => {
    const seen = envFor('rbac-live', env);
    assert.equal(seen.RBAC_ADMIN_PASSWORD, 'a');
    assert.equal(seen.RBAC_MEMBER_PASSWORD, 'b');
    assert.equal(seen.E2E_ADMIN_PASSWORD, undefined);
    assert.equal(seen.PATH, '/bin');
  });

  test('the browser tests get the E2E_ variables and nothing of the probe', () => {
    const seen = envFor('e2e', env);
    assert.equal(seen.E2E_ADMIN_PASSWORD, 'c');
    assert.equal(seen.E2E_BASE_URL, 'http://web');
    assert.equal(seen.RBAC_ADMIN_PASSWORD, undefined);
  });

  test('every other check (the tooling tests spawn the probe themselves) gets neither', () => {
    for (const id of ['lint', 'scripts', 'server-security', 'client', 'audit']) {
      const seen = envFor(id, env);
      assert.deepEqual(Object.keys(seen).filter((k) => k.startsWith('RBAC_') || k.startsWith('E2E_ADMIN')), [], id);
      assert.equal(seen.PATH, '/bin');
    }
  });

  test('does not change the environment it is given', () => {
    envFor('lint', env);
    assert.equal(env.RBAC_ADMIN_PASSWORD, 'a');
  });
});

describe('overall and rendering', () => {
  const results = [
    { id: 'lint', title: 'Lint', status: 'pass', seconds: 12.34, detail: '' },
    { id: 'client', title: 'Client tests', status: 'pass', seconds: 70, detail: '1585 tests' },
    { id: 'audit', title: 'Dependency audit', status: 'fail', seconds: 3, detail: '1 high advisory' },
    { id: 'e2e', title: 'Browser tests', status: 'skip', seconds: 0, detail: 'stack not running' },
  ];

  test('one failure fails the run; skips alone do not', () => {
    assert.equal(overall(results), 'fail');
    assert.equal(overall(results.filter((r) => r.status !== 'fail')), 'pass');
    assert.equal(overall([]), 'pass');
  });

  test('the table shows every stage with its status, time and detail, and the verdict', () => {
    const text = renderTable(results);
    for (const word of ['Lint', 'Client tests', 'PASS', 'FAIL', 'SKIP', '1585 tests', '1 high advisory', '12s']) assert.ok(text.includes(word), `missing ${word}\n${text}`);
    assert.match(text, /1 failed/);
  });

  test('the markdown report is a table with the same rows', () => {
    const md = renderMarkdown(results, { startedAt: '2026-12-24T10:00:00.000Z', node: 'v20.1.0' });
    assert.match(md, /^# Verification report/m);
    assert.match(md, /\| Lint \| pass \|/);
    assert.match(md, /Node v20\.1\.0/);
  });
});
