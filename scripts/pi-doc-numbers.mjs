#!/usr/bin/env node
// pi-doc-numbers - print every number the docs quote, computed instead of typed.
//
//   node scripts/pi-doc-numbers.mjs              # doctor + real `node --test` per file
//   node scripts/pi-doc-numbers.mjs --no-tests   # doctor + static `^test(` counts (fast)
//   node scripts/pi-doc-numbers.mjs --json       # the same data as JSON
//
// Why this exists: docs/pi-upgrade.md said "doctor 全部 24–25 项" and "测试 45 条", CHANGELOG
// said "12 项 / 24→28 / 24 条失败", and every one of those rotted the moment a check or a test
// was added. A number that only a human maintains is a number that is wrong. The docs now
// quote this script's output, and the CHANGELOG entries say which run produced them.
//
// Read-only: doctor modes are run with --json, tests are run from the repo, nothing is written.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const AGENT = path.resolve(SCRIPT_DIR, '..');
const DOCTOR = path.join(AGENT, 'scripts', 'pi-doctor.mjs');

// Every test file in the repo. Listed explicitly (not globbed) so a file that disappears is a
// loud failure instead of a smaller total.
const TEST_FILES = [
  'scripts/pi-doctor.test.mjs',
  'scripts/compact-tools-config.test.mjs',
  'extensions/resident-memory.test.mjs',
  'scripts/magic-context-home.test.mjs',
  'scripts/magic-context-overflow.test.mjs',
  'extensions/pi-approval/approval.test.mjs',
];

const MODES = [
  ['default', []],
  ['core', ['--modules', 'core']],
  ['memory', ['--modules', 'memory']],
  ['magpie', ['--modules', 'magpie']],
];

// Window sizes the experiment doc talks about (16K / 128K small models, 1M for the A/B lane).
// These are inputs, not computed values; the clamp outputs below come from the installed code.
const WINDOWS = [16000, 128000, 1000000];

const runNode = (args, options = {}) => spawnSync(process.execPath, args, {
  encoding: 'utf8',
  timeout: 300000,
  ...options,
});

function doctorMode(modeArgs) {
  const result = runNode([DOCTOR, '--json', ...modeArgs], { cwd: AGENT });
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    return { error: 'stdout is not JSON: ' + String(result.stderr || '').split('\n')[0] };
  }
  return {
    items: report.results.length,
    PASS: report.counts.PASS,
    WARN: report.counts.WARN,
    FAIL: report.counts.FAIL,
    exit: result.status,
  };
}

/** Static case count: `test(` at the start of a line, which is how this repo writes them. */
function staticCount(rel) {
  const text = fs.readFileSync(path.join(AGENT, rel), 'utf8');
  return (text.match(/^test\(/gm) || []).length;
}

/** Executed case count from TAP, which is stable across Node's default reporter changes. */
function executedCount(rel) {
  const result = runNode(['--test', '--test-reporter=tap', rel], { cwd: AGENT });
  const text = String(result.stdout || '');
  const num = (name) => {
    const match = new RegExp('^# ' + name + ' (\\d+)$', 'm').exec(text);
    return match ? Number(match[1]) : undefined;
  };
  // Node exits non-zero when a test fails, and that is exactly when the numbers matter most,
  // so the counts are still read and reported (with the failure visible in `fail`).
  return { pass: num('pass'), fail: num('fail'), tests: num('tests'), exit: result.status };
}

/**
 * MAX_EXECUTE_THRESHOLD from the installed Magic Context bundle: the clamp is
 * `Math.min(value, contextLimit * MAX_EXECUTE_THRESHOLD / 100)`
 * (dist/index.js, `resolveExecuteThresholdDetail`). Read, not assumed.
 */
function maxExecuteThreshold() {
  const dir = path.join(AGENT, 'vendor', 'node_modules', '@cortexkit', 'pi-magic-context', 'dist');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.js')) : [];
  for (const name of files) {
    const hit = /var MAX_EXECUTE_THRESHOLD = (\d+);/.exec(fs.readFileSync(path.join(dir, name), 'utf8'));
    if (hit) return { value: Number(hit[1]), source: 'vendor/node_modules/@cortexkit/pi-magic-context/dist/' + name };
  }
  return undefined;
}

/** The pinned ratio threshold from the repo copy of the Magic Context config. */
function ratioThreshold() {
  const file = path.join(AGENT, 'magic-context-config', 'cortexkit', 'magic-context.jsonc');
  if (!fs.existsSync(file)) return undefined;
  const hit = /"execute_threshold_percentage"\s*:\s*(\d+)/.exec(fs.readFileSync(file, 'utf8'));
  return hit ? Number(hit[1]) : undefined;
}

const thousands = (value) => Math.floor(value).toLocaleString('en-US');

// ------------------------------------------------------------------ collect

const doctor = {};
for (const [name, args] of MODES) doctor[name] = doctorMode(args);

const withTests = !process.argv.includes('--no-tests');
const tests = TEST_FILES.map((rel) => {
  const row = { file: rel, declared: staticCount(rel) };
  if (withTests) Object.assign(row, executedCount(rel));
  return row;
});
const totals = {
  declared: tests.reduce((sum, row) => sum + row.declared, 0),
  tests: withTests ? tests.reduce((sum, row) => sum + (row.tests || 0), 0) : undefined,
  pass: withTests ? tests.reduce((sum, row) => sum + (row.pass || 0), 0) : undefined,
  fail: withTests ? tests.reduce((sum, row) => sum + (row.fail || 0), 0) : undefined,
};

const clamp = {
  maxExecuteThreshold: maxExecuteThreshold(),
  ratio: ratioThreshold(),
  rows: [],
};
if (clamp.maxExecuteThreshold && clamp.ratio) {
  for (const window of WINDOWS) {
    clamp.rows.push({
      window,
      capTokens: window * clamp.maxExecuteThreshold.value / 100,
      ratioTokens: window * clamp.ratio / 100,
    });
  }
}

// ------------------------------------------------------------------- print

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ doctor, tests, totals, clamp }, null, 2));
  process.exit(0);
}

const pad = (text, width) => String(text).padEnd(width);

console.log('pi-doc-numbers - computed from the installed deployment, not typed by hand');
console.log('');
console.log('== doctor: node scripts/pi-doctor.mjs (--json)');
console.log(pad('mode', 10) + pad('items', 7) + pad('PASS', 6) + pad('WARN', 6) + pad('FAIL', 6) + 'exit');
for (const [name] of MODES) {
  const row = doctor[name];
  if (row.error) {
    console.log(pad(name, 10) + row.error);
    continue;
  }
  console.log(pad(name, 10) + pad(row.items, 7) + pad(row.PASS, 6) + pad(row.WARN, 6) + pad(row.FAIL, 6) + row.exit);
}

console.log('');
console.log('== tests: ' + (withTests ? 'node --test per file (executed, TAP)' : 'static `^test(` count, --no-tests'));
console.log(pad('file', 46) + pad('declared', 9) + (withTests ? pad('tests', 7) + pad('pass', 6) + 'fail' : ''));
for (const row of tests) {
  console.log(pad(row.file, 46) + pad(row.declared, 9) + (withTests
    ? pad(row.tests, 7) + pad(row.pass, 6) + row.fail
    : ''));
}
console.log(pad('total', 46) + pad(totals.declared, 9) + (withTests
  ? pad(totals.tests, 7) + pad(totals.pass, 6) + totals.fail
  : ''));

console.log('');
console.log('== clamp: execute_threshold_tokens (installed Magic Context formula)');
if (!clamp.maxExecuteThreshold) {
  console.log('MAX_EXECUTE_THRESHOLD not found in vendor/node_modules/@cortexkit/pi-magic-context/dist');
} else if (!clamp.ratio) {
  console.log('execute_threshold_percentage not found in magic-context-config/cortexkit/magic-context.jsonc');
} else {
  console.log('MAX_EXECUTE_THRESHOLD = ' + clamp.maxExecuteThreshold.value
    + '   (' + clamp.maxExecuteThreshold.source + ')');
  console.log('execute_threshold_percentage = ' + clamp.ratio + '   (magic-context-config/cortexkit/magic-context.jsonc)');
  console.log(pad('window', 10) + pad(clamp.maxExecuteThreshold.value + '% x window', 16) + clamp.ratio + '% x window');
  for (const row of clamp.rows) {
    console.log(pad(thousands(row.window), 10) + pad(thousands(row.capTokens), 16) + thousands(row.ratioTokens));
  }
}

const failed = Object.values(doctor).some((row) => row.error || row.FAIL > 0)
  || (withTests && (totals.fail || 0) > 0);
process.exit(failed ? 1 : 0);
