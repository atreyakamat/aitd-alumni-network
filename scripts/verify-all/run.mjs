#!/usr/bin/env node
// `npm run verify`: runs every automated check of the project, one after the other, and prints one table.
//
//   npm run verify                      lint, type checks, all server suites (unit, integration, security, contract),
//                                       client tests, tooling tests and the dependency audit  (about 10 minutes)
//   npm run verify -- --fast            only the quick ones: lint, type checks, server unit, client, tooling (about 3 minutes)
//   npm run verify -- --all             everything above plus the production build, browser tests and the live permission probe
//   npm run verify -- --with-build --with-e2e --with-live     add them one by one
//   npm run verify -- --only client,lint    --skip audit    --list    --bail (stop at the first failure)
//
// The browser tests and the live probe need the app running (E2E_BASE_URL, default http://localhost:3005, and
// E2E_API_URL, default http://localhost:5050/api); without it they are skipped with the reason. The live probe also needs
// RBAC_ADMIN_EMAIL and RBAC_ADMIN_PASSWORD (a test administrator, e.g. from `npm run db:seed:demo`); the browser tests take
// E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD for the sign-in journey. Passwords are only read from the environment.
//
// Nothing here starts Docker. Reports: verify-report/verify-all/report.md and report.json, one log per check in logs/.
// Exit code 0 when no check failed (skips do not fail a run), 1 otherwise, 2 for bad arguments.

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { STAGES, selectStages, parseCounts, renderTable, renderMarkdown, overall, envFor } from './lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const outDir = path.join(root, 'verify-report', 'verify-all');
const STAGE_TIMEOUT_MS = 25 * 60 * 1000;

const { values } = (() => {
  try {
    return parseArgs({
      options: {
        fast: { type: 'boolean' },
        all: { type: 'boolean' },
        'with-build': { type: 'boolean' },
        'with-e2e': { type: 'boolean' },
        'with-live': { type: 'boolean' },
        only: { type: 'string' },
        skip: { type: 'string' },
        list: { type: 'boolean' },
        bail: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
})();

if (values.help) {
  console.log('See the comment at the top of scripts/verify-all/run.mjs, or docs/TESTING.md ("Run everything").');
  process.exit(0);
}

const csv = (text) => (text ? text.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
let stages;
try {
  stages = selectStages({
    only: csv(values.only),
    skip: csv(values.skip),
    fast: values.fast,
    withBuild: values['with-build'] || values.all,
    withE2e: values['with-e2e'] || values.all,
    withLive: values['with-live'] || values.all,
  });
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

if (values.list) {
  for (const s of STAGES) console.log(`${stages.includes(s) ? '*' : ' '} ${s.id.padEnd(18)} ${s.title}`);
  console.log('\n* = would run with these options');
  process.exit(0);
}

const apiUrl = (process.env.E2E_API_URL || 'http://localhost:5050/api').replace(/\/$/, '');
const webUrl = (process.env.E2E_BASE_URL || 'http://localhost:3005').replace(/\/$/, '');

const reachable = async (url) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return response.status < 500;
  } catch {
    return false;
  }
};

/** Returns a reason to skip a stage, or '' when it can run. */
async function skipReason(stage) {
  if (stage.needs !== 'stack') return '';
  const healthUrl = `${apiUrl.replace(/\/api$/, '')}/health`;
  if (!(await reachable(healthUrl)) || !(await reachable(`${webUrl}/login`))) {
    return `the app is not running (API ${healthUrl}, web ${webUrl}); start it or set E2E_API_URL / E2E_BASE_URL`;
  }
  if (stage.id === 'rbac-live' && !(process.env.RBAC_ADMIN_EMAIL && process.env.RBAC_ADMIN_PASSWORD)) {
    return 'set RBAC_ADMIN_EMAIL and RBAC_ADMIN_PASSWORD (a test administrator)';
  }
  return '';
}

// The live probe also checks that a member and a plain administrator are refused where they must be, when their addresses are given
// (their passwords are read by the probe itself from RBAC_MEMBER_PASSWORD / RBAC_PLAIN_ADMIN_PASSWORD, never from the command line).
const extraProbeArgs = () =>
  [
    process.env.RBAC_MEMBER_EMAIL && process.env.RBAC_MEMBER_PASSWORD ? `--member-email ${process.env.RBAC_MEMBER_EMAIL}` : '',
    process.env.RBAC_PLAIN_ADMIN_EMAIL && process.env.RBAC_PLAIN_ADMIN_PASSWORD ? `--plain-admin-email ${process.env.RBAC_PLAIN_ADMIN_EMAIL}` : '',
  ]
    .filter(Boolean)
    .join(' ');

const fill = (command) =>
  command
    .replace('%API%', apiUrl)
    .replace('%RBAC_ADMIN_EMAIL%', process.env.RBAC_ADMIN_EMAIL ?? '')
    .concat(command.includes('rbac-live') ? ` ${extraProbeArgs()}` : '');

function run(command, logFile, env) {
  return new Promise((resolve) => {
    const started = Date.now();
    let output = '';
    const child = spawn(command, { cwd: root, shell: true, env: { ...env, FORCE_COLOR: '0', CI: process.env.CI ?? '1' } });
    const keep = (chunk) => {
      output += chunk;
      if (output.length > 2_000_000) output = output.slice(-1_000_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill(), STAGE_TIMEOUT_MS);
    child.on('close', async (code) => {
      clearTimeout(timer);
      await writeFile(logFile, output).catch(() => {});
      resolve({ code, output, seconds: (Date.now() - started) / 1000 });
    });
    child.on('error', async (error) => {
      clearTimeout(timer);
      resolve({ code: 1, output: String(error), seconds: (Date.now() - started) / 1000 });
    });
  });
}

const failureHint = (output) => {
  const lines = output.split('\n').map((l) => l.trim()).filter(Boolean);
  const first = lines.find((l) => /\b(FAIL|failed|error|Error|✕|●)\b/.test(l));
  return (first ?? lines.at(-1) ?? '').slice(0, 110);
};

await mkdir(path.join(outDir, 'logs'), { recursive: true });
const startedAt = new Date().toISOString();
const results = [];
console.log(`Running ${stages.length} checks (${stages.map((s) => s.id).join(', ')})\n`);

for (const stage of stages) {
  const reason = await skipReason(stage);
  if (reason) {
    results.push({ id: stage.id, title: stage.title, status: 'skip', seconds: 0, detail: reason });
    console.log(`SKIP  ${stage.title}: ${reason}`);
    continue;
  }
  process.stdout.write(`....  ${stage.title} `);
  const { code, output, seconds } = await run(fill(stage.command), path.join(outDir, 'logs', `${stage.id}.log`), envFor(stage.id, process.env));
  const counts = parseCounts(output);
  const result =
    code === 0
      ? { id: stage.id, title: stage.title, status: 'pass', seconds, detail: counts }
      : { id: stage.id, title: stage.title, status: 'fail', seconds, detail: counts || failureHint(output) };
  results.push(result);
  console.log(`${result.status === 'pass' ? 'PASS' : 'FAIL'} (${Math.round(seconds)}s) ${result.detail}`);
  if (result.status === 'fail' && values.bail) break;
}

console.log(`\n${renderTable(results)}\n`);
await writeFile(path.join(outDir, 'report.md'), renderMarkdown(results, { startedAt, node: process.version }));
await writeFile(path.join(outDir, 'report.json'), JSON.stringify({ startedAt, node: process.version, overall: overall(results), results }, null, 2));
console.log(`Report: ${path.relative(root, path.join(outDir, 'report.md'))}   Logs: ${path.relative(root, path.join(outDir, 'logs'))}`);
if (results.some((r) => r.status === 'fail')) console.log('A failed check has its full output in logs/<check>.log');
process.exit(overall(results) === 'pass' ? 0 : 1);
