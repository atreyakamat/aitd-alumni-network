// The pure parts of `npm run verify` (scripts/verify-all/run.mjs): which stages exist, which ones a run selects, how a
// test runner's summary is read, and how the result is shown. No I/O here, so it is all unit-tested.

/**
 * Every check, in the order they run. `quick` stages are the ones `--fast` keeps. `opt` names the flag that adds a stage
 * that is not part of a normal run. `needs` lists what the stage needs from the machine ('stack' = the app running).
 */
export const STAGES = [
  { id: 'lint', title: 'Lint (client and server)', command: 'npm run lint', quick: true },
  { id: 'typecheck-server', title: 'Type check, server', command: 'npm run typecheck -w server', quick: true },
  { id: 'typecheck-client', title: 'Type check, client', command: 'npm run typecheck -w client', quick: true },
  { id: 'server-unit', title: 'Server unit tests', command: 'npm run test:unit -w server', quick: true },
  { id: 'server-integration', title: 'Server integration tests (PostgreSQL)', command: 'npm run test:integration -w server' },
  { id: 'server-security', title: 'Server security tests (PostgreSQL)', command: 'npm run test:security -w server' },
  { id: 'server-contract', title: 'Client/server contract tests (PostgreSQL)', command: 'npm run test:contract -w server' },
  { id: 'client', title: 'Client tests', command: 'npm test -w client', quick: true },
  { id: 'scripts', title: 'Tooling tests (Docker verification, security, load)', command: 'npm run test:scripts', quick: true },
  { id: 'audit', title: 'Dependency audit (production, with allowlist)', command: 'node scripts/security/static-scan.mjs --out verify-report/verify-all/audit --only audit' },
  { id: 'build', title: 'Production build (client and server)', command: 'npm run build', opt: 'withBuild' },
  { id: 'e2e', title: 'Browser tests (Playwright, axe)', command: 'npx playwright test', opt: 'withE2e', needs: 'stack' },
  {
    id: 'rbac-live',
    title: 'Live permission probe (every route)',
    command: 'node scripts/security/rbac-live.mjs --api %API% --admin-email %RBAC_ADMIN_EMAIL% --out verify-report/verify-all/rbac-live.json',
    opt: 'withLive',
    needs: 'stack',
  },
];

const byId = new Map(STAGES.map((s) => [s.id, s]));
const unknown = (name) => new Error(`unknown stage "${name}"; the stages are: ${STAGES.map((s) => s.id).join(', ')}`);

/** Which stages a run executes, in the order of STAGES. */
export function selectStages({ only, skip, fast, withBuild, withE2e, withLive } = {}) {
  for (const name of [...(only ?? []), ...(skip ?? [])]) if (!byId.has(name)) throw unknown(name);
  const flags = { withBuild, withE2e, withLive };
  return STAGES.filter((stage) => {
    if (only?.length) return only.includes(stage.id);
    if (skip?.includes(stage.id)) return false;
    if (stage.opt) return Boolean(flags[stage.opt]);
    if (fast) return Boolean(stage.quick);
    return true;
  });
}

// eslint-disable-next-line no-control-regex
const stripColour = (text) => text.replace(/\u001b\[[0-9;]*m/g, '');

const numbers = (text, words) =>
  words.map((word) => {
    const match = text.match(new RegExp(`(\\d+)\\s+${word}`));
    return [word, match ? Number(match[1]) : 0];
  });

const describe = (counts, total) => {
  const failed = counts.find(([w]) => w === 'failed')?.[1] ?? 0;
  const passed = counts.find(([w]) => w === 'passed')?.[1] ?? 0;
  const order = ['failed', 'flaky', 'passed', 'skipped', 'todo'];
  const parts = counts
    .filter(([w, n]) => n > 0 && order.includes(w))
    .sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]))
    .map(([w, n]) => `${n} ${w}`);
  if (failed === 0 && passed > 0 && parts.length === 1 && total === passed) return `${passed} tests`;
  return parts.join(', ');
};

/** The one-line "how many tests" of a runner's summary (jest, vitest, node:test, Playwright); '' when it is not recognised. */
export function parseCounts(output) {
  const text = stripColour(output ?? '');

  const jest = text.match(/^Tests:\s+(.*)$/m);
  if (jest) {
    const line = jest[1];
    const total = Number(line.match(/(\d+)\s+total/)?.[1]);
    return describe(numbers(line, ['failed', 'skipped', 'todo', 'passed']), total);
  }

  const vitest = text.match(/^\s*Tests\s+(.*?)\s+\((\d+)\)/m);
  if (vitest) return describe(numbers(vitest[1], ['failed', 'skipped', 'passed']), Number(vitest[2]));

  if (/^ℹ tests \d+/m.test(text)) {
    const pick = (word) => Number(text.match(new RegExp(`^ℹ ${word} (\\d+)`, 'm'))?.[1] ?? 0);
    return describe([['failed', pick('fail')], ['skipped', pick('skipped')], ['passed', pick('pass')]]);
  }

  const playwright = text.match(/^\s*(\d+) (?:passed|failed|skipped|flaky)\b.*$/m);
  if (playwright) {
    const pick = (word) => Number(text.match(new RegExp(`^\\s*(\\d+) ${word}\\b`, 'm'))?.[1] ?? 0);
    return describe([['failed', pick('failed')], ['flaky', pick('flaky')], ['skipped', pick('skipped')], ['passed', pick('passed')]]);
  }
  return '';
}

/**
 * The environment one check runs with. The live probe's and the browser tests' sign-in details (RBAC_*, E2E_ADMIN_*) are given to
 * those checks only: the other checks, which include tests that start the probe against a fake server, must not inherit them.
 */
export function envFor(stageId, env) {
  const own = stageId === 'rbac-live' ? /^RBAC_/ : stageId === 'e2e' ? /^E2E_/ : null;
  const credentials = /^(RBAC_|E2E_ADMIN)/;
  return Object.fromEntries(Object.entries(env).filter(([key]) => !credentials.test(key) || (own && own.test(key))));
}

/** 'fail' when any stage failed, else 'pass' (skips never fail a run, but they are listed). */
export const overall = (results) => (results.some((r) => r.status === 'fail') ? 'fail' : 'pass');

const clock = (seconds) => {
  const whole = Math.round(seconds);
  return whole >= 60 ? `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s` : `${whole}s`;
};

const tally = (results) => ({
  passed: results.filter((r) => r.status === 'pass').length,
  failed: results.filter((r) => r.status === 'fail').length,
  skipped: results.filter((r) => r.status === 'skip').length,
});

export function renderTable(results) {
  const width = Math.max(...results.map((r) => r.title.length), 10);
  const lines = results.map(
    (r) => `${r.status.toUpperCase().padEnd(4)}  ${r.title.padEnd(width)}  ${clock(r.seconds).padStart(6)}  ${r.detail ?? ''}`.trimEnd(),
  );
  const { passed, failed, skipped } = tally(results);
  const verdict = overall(results) === 'pass' ? 'ALL CHECKS PASSED' : 'SOME CHECKS FAILED';
  return [...lines, '', `${verdict}: ${passed} passed, ${failed} failed, ${skipped} skipped`].join('\n');
}

export function renderMarkdown(results, { startedAt, node }) {
  const { passed, failed, skipped } = tally(results);
  return [
    '# Verification report',
    '',
    `Started ${startedAt}, Node ${node}. ${passed} passed, ${failed} failed, ${skipped} skipped.`,
    '',
    '| Check | Result | Time | Detail |',
    '|---|---|---|---|',
    ...results.map((r) => `| ${r.title} | ${r.status} | ${clock(r.seconds)} | ${(r.detail ?? '').replace(/\|/g, '/')} |`),
    '',
  ].join('\n');
}
