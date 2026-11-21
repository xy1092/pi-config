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
// Two rules this script keeps, because it is the thing the docs trust:
//   - a failure is never printed as a success. Any doctor FAIL, any failing test and any test
//     run that did not finish (killed by a signal, no TAP summary) exits non-zero, in text
//     mode AND in --json mode. Interrupted runs are listed separately: "0 failed" and "the
//     run was cut off" are different facts and were once printed as the same line.
//   - numbers are read by a parser, not by a regex. `execute_threshold_percentage` accepts a
//     number or a per-model object, may be fractional, and the config is JSONC - a regex read
//     `60.5` as `60`, skipped the object form entirely, and could match a value inside a
//     comment. This script parses the file with Magic Context's own JSONC parser and, when the
//     value is not a number or a numeric `default`, says so instead of guessing.
//
// Read-only: doctor modes are run with --json, tests are run from the repo, nothing is written.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const AGENT = path.resolve(SCRIPT_DIR, '..');
const DOCTOR = path.join(AGENT, 'scripts', 'pi-doctor.mjs');

// Every test file in the repo. Listed explicitly (not globbed) so a file that disappears is a
// loud failure instead of a smaller total. PI_DOC_NUMBERS_TEST_FILES overrides the list: that is
// how the script's own tests point it at a passing, a failing and an interrupted fixture
// without touching the real suite.
const DEFAULT_TEST_FILES = [
  'scripts/pi-doctor.test.mjs',
  'scripts/compact-tools-config.test.mjs',
  'extensions/resident-memory.test.mjs',
  'scripts/magic-context-home.test.mjs',
  'scripts/magic-context-overflow.test.mjs',
  'extensions/pi-approval/approval.test.mjs',
  // The docs' own bash fences and the rollback block: a documented command that cannot be
  // pasted is a bug in the docs, and three reviews in a row found one.
  'scripts/docs-commands.test.mjs',
  // This script's own tests. They are safe to execute because every child run below points at
  // either --no-tests or a fixture file list; the depth guard (line 56) is the backstop if that
  // ever stops being true. Leaving the file out made the docs' "8 test files" unverifiable.
  'scripts/pi-doc-numbers.test.mjs',
];
// Hard stop for the recursion described above: a second nest level is always a bug, never work.
if (Number(process.env.PI_DOC_NUMBERS_DEPTH || 0) >= 2) {
  console.error('pi-doc-numbers: refusing to nest test runs deeper than 2 levels (recursion guard)');
  process.exit(2);
}

const TEST_FILES = process.env.PI_DOC_NUMBERS_TEST_FILES
  ? process.env.PI_DOC_NUMBERS_TEST_FILES.split(',').map((entry) => entry.trim()).filter(Boolean)
  : DEFAULT_TEST_FILES;
// The repo copy of the Magic Context config, and the file this script reads the ratio from.
const CONFIG_FILE = process.env.PI_DOC_NUMBERS_CONFIG
  || path.join(AGENT, 'magic-context-config', 'cortexkit', 'magic-context.jsonc');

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

/**
 * The executed counts from a TAP stream. Every field is undefined when the summary is missing,
 * which is the signature of a run that never finished - not of a run with zero failures.
 */
export function countsFromTap(text) {
  const num = (name) => {
    const match = new RegExp('^# ' + name + ' (\\d+)$', 'm').exec(String(text || ''));
    return match ? Number(match[1]) : undefined;
  };
  return { tests: num('tests'), pass: num('pass'), fail: num('fail') };
}

/**
 * Run one test file and report both the counts and whether the run finished.
 *
 * Node exits non-zero when a test fails, and that is exactly when the numbers matter most, so
 * the counts are read even then. But a signal (`SIGKILL`, `SIGTERM` from the timeout) or a TAP
 * stream without the `# tests` summary means the file was cut off: its counts are unknown, and
 * unknown must never be summed as zero.
 */
export function tapOutcome(text, status, signal) {
  const counts = countsFromTap(text);
  // Every summary line counts. `# fail` used to be optional: a TAP stream without it summed to
  // zero failures and the run exited 0, which is how a truncated summary read as a green suite.
  const missing = ['tests', 'pass', 'fail'].filter((key) => counts[key] === undefined);
  let interrupted;
  if (signal) interrupted = 'killed by ' + signal;
  else if (missing.length === 3) interrupted = 'no TAP summary (exit ' + status + ')';
  else if (missing.length > 0) {
    interrupted = 'incomplete TAP summary (missing # ' + missing.join(', # ') + ', exit ' + status + ')';
  }
  return { ...counts, exit: status, interrupted };
}

function executedCount(rel) {
  // NODE_TEST_CONTEXT is inherited when this script itself runs under `node --test` (as its own
  // test file does). A child `node --test` that sees it switches to the parent-runner protocol
  // and prints NO TAP at all, which used to look like "0 failures". Dropping it makes the count
  // identical whether the script is started by hand or from a test.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  // Recursion fuse: every nesting level increments the depth, so a test file that spawns this
  // script can never spawn the suite again. Without it, `run([], ...)` inside the test file
  // re-ran the whole suite (including that file) and each level forked another runner.
  const depth = Number(process.env.PI_DOC_NUMBERS_DEPTH || 0);
  env.PI_DOC_NUMBERS_DEPTH = String(depth + 1);
  const result = runNode(['--test', '--test-reporter=tap', rel], { cwd: AGENT, env });
  const signal = result.signal === null || result.signal === undefined ? undefined : String(result.signal);
  return tapOutcome(result.stdout, result.status, signal);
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

/**
 * OUTPUT_RESERVE_CAP_RATIO from the installed `window-geometry.ts`: the usable window is
 * `context - min(maxTokens, context * OUTPUT_RESERVE_CAP_RATIO)` for a shared-window provider
 * (`catalogOutputReserve`, bundled at dist/index-zapgkmp7.js). Read, not assumed - the docs
 * that multiplied a round "1M window" by 60% were wrong precisely because they never did this.
 */
function outputReserveCap() {
  const dir = path.join(AGENT, 'vendor', 'node_modules', '@cortexkit', 'pi-magic-context', 'dist');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.js')) : [];
  for (const name of files) {
    const hit = /var OUTPUT_RESERVE_CAP_RATIO = ([0-9.]+);/.exec(fs.readFileSync(path.join(dir, name), 'utf8'));
    if (hit) return { value: Number(hit[1]), source: 'vendor/node_modules/@cortexkit/pi-magic-context/dist/' + name };
  }
  return undefined;
}

/** The models docs/mc-experiment-design.md names when it talks about the 60% threshold. */
const WINDOW_MODELS = [
  ['magpie', 'auto/deepseek-v4-pro'],
  ['deepseek', 'deepseek-v4-pro'],
];

/**
 * Usable context windows for the models the experiment doc names.
 *
 * The doc quoted "60% ≈ 600k" from a 1,000,000-token window. The models it actually keys the
 * experiment on are 1,048,576 and 1,000,000 tokens, and Magic Context reserves the output limit
 * (capped at 25% of the window), so the numbers that belong in the doc are these.
 */
function windowRows(ratio, cap) {
  let registry;
  try {
    registry = JSON.parse(fs.readFileSync(path.join(AGENT, 'models.json'), 'utf8'));
  } catch (error) {
    return WINDOW_MODELS.map(([provider, model]) => ({
      provider, model, error: 'models.json is unreadable: ' + (error && error.message ? error.message : String(error)),
    }));
  }
  return WINDOW_MODELS.map(([provider, model]) => {
    const providerBlock = (registry.providers || {})[provider];
    const entry = ((providerBlock && providerBlock.models) || []).find((candidate) => candidate.id === model);
    if (!entry) return { provider, model, error: 'is not in models.json providers.' + provider };
    const context = entry.contextWindow;
    if (!Number.isFinite(context) || context <= 0) {
      return { provider, model, error: 'has no numeric contextWindow in models.json' };
    }
    const maxTokens = Number.isFinite(entry.maxTokens) ? entry.maxTokens : 0;
    const reserve = Math.min(maxTokens, Math.floor(context * cap));
    const usable = Math.floor(context - reserve);
    return {
      provider,
      model,
      context,
      maxTokens,
      reserve,
      usable,
      ratioTokens: ratio === undefined ? undefined : Math.round(usable * ratio / 100),
    };
  });
}

/**
 * Magic Context's own JSONC parser (`comment-json`, a dependency of the installed package):
 * the config is JSONC, so comments must be skipped structurally and never text-matched.
 */
function loadJsonc() {
  try {
    const requireFromAgent = createRequire(path.join(AGENT, 'noop.js'));
    const loaded = requireFromAgent(path.join(AGENT, 'vendor', 'node_modules', 'comment-json'));
    return typeof loaded.parse === 'function' ? loaded.parse : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `execute_threshold_percentage` as one number, from either accepted shape.
 *
 * The schema is `union([number, object({default: number}).catchall(number)])`, so a per-model
 * object is a legal config; the clamp table needs the `default` entry. A value this function
 * cannot turn into a number is an error string, never a fallback number.
 */
export function thresholdPercentage(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return { value, form: 'number' };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (typeof value.default === 'number' && Number.isFinite(value.default)) {
      const models = Object.keys(value).length - 1;
      return { value: value.default, form: 'per-model object, `default` entry' + (models > 0 ? ' (' + models + ' model override(s) ignored)' : '') };
    }
    return { error: 'is a per-model object with no numeric `default` entry; the window clamp has no single ratio' };
  }
  if (value === undefined) return { error: 'is not set in ' + CONFIG_FILE };
  return { error: 'is ' + JSON.stringify(value) + ', which is neither a number nor a per-model object' };
}

/** The ratio threshold, parsed out of the JSONC config file. */
function ratioThreshold() {
  if (!fs.existsSync(CONFIG_FILE)) return { error: 'config file not found: ' + CONFIG_FILE, missing: true };
  const parse = loadJsonc();
  if (!parse) return { error: 'JSONC parser unavailable (vendor/node_modules/comment-json); refusing to regex the config' };
  let config;
  try {
    config = parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (error) {
    return { error: 'config is not parsable JSONC: ' + (error && error.message ? error.message : String(error)) };
  }
  const found = thresholdPercentage(config && config.execute_threshold_percentage);
  return found.error ? { error: 'execute_threshold_percentage ' + found.error } : { ...found, file: CONFIG_FILE };
}

const thousands = (value) => Math.floor(value).toLocaleString('en-US');

/**
 * The verdict: which runs are bad, and which ones merely did not finish.
 *
 * `fail > 0` is the obvious case. The one that used to slip through is a test process killed by
 * a signal or a TAP stream with no summary: no `# fail` line, so the summed failures were 0 and
 * the script exited 0 on a suite that never completed. A ratio the config cannot supply is a
 * failure too - the clamp table would otherwise be silently absent - unless the config file
 * itself is missing, which is a different (deployment) problem.
 */
export function judge({ doctor, tests, withTests, clamp, windows }) {
  // `exit !== 0` matters on its own: a doctor that prints valid JSON with 0 FAIL and still
  // exits 1 (an abnormal exit) used to be read as a clean run, because only FAIL was counted.
  const doctorFailures = Object.entries(doctor)
    .filter(([, row]) => row.error || row.FAIL > 0 || row.exit !== 0)
    .map(([name, row]) => (row.error || row.FAIL > 0
      ? name
      : name + ' (exit ' + row.exit + ' with 0 FAIL; the run did not finish cleanly)'));
  const interrupted = withTests
    ? tests.filter((row) => row.interrupted).map((row) => row.file + ' (' + row.interrupted + ')')
    : [];
  const testFailures = withTests
    ? tests.filter((row) => !row.interrupted && ((row.fail || 0) > 0 || (row.exit !== undefined && row.exit !== 0)))
      .map((row) => row.file + ' (' + (row.fail || 0) + ' failed, exit ' + row.exit + ')')
    : [];
  // An empty selection is not "0 failures": `PI_DOC_NUMBERS_TEST_FILES=,` printed
  // withTests:true, executed nothing and exited 0, which is a green report about no suite.
  const selectionFailures = tests.length === 0
    ? ['no test files selected (PI_DOC_NUMBERS_TEST_FILES is empty); there is nothing to report']
    : [];
  // A ratio the script cannot read is a failure - including a config file that is not there.
  // Skipping `missing` printed a report with no clamp table and exit 0.
  const clampFailures = clamp && clamp.ratio && clamp.ratio.error ? [clamp.ratio.error] : [];
  const windowFailures = (windows || []).filter((row) => row.error).map((row) => row.provider + '/' + row.model + ' ' + row.error);
  return {
    doctorFailures,
    testFailures,
    interrupted,
    selectionFailures,
    clampFailures,
    windowFailures,
    failed: doctorFailures.length > 0 || testFailures.length > 0 || interrupted.length > 0
      || selectionFailures.length > 0 || clampFailures.length > 0 || windowFailures.length > 0,
  };
}

// ------------------------------------------------------------------ collect

/**
 * Test files bare `node --test` would discover that are NOT in the list above.
 *
 * Node's discovery ignores .gitignore and only skips `node_modules` and dot-directories, so the
 * gitignored archive under `backups/` is scanned too: one of its files imports a vendor chunk the
 * archive does not contain, and a bare `node --test` therefore exits 1 on a file no commit owns.
 * Reported, not failed: the archive belongs to the operator, and the canonical command is the
 * explicit list the docs print.
 */
function untrackedTestFiles() {
  const tracked = new Set();
  const listed = spawnSync('git', ['-C', AGENT, 'ls-files', '--', '*.test.mjs'], { encoding: 'utf8' });
  if (listed.status === 0) {
    for (const line of listed.stdout.split('\n')) if (line.trim() !== '') tracked.add(line.trim());
  }
  const extra = [];
  const walk = (dir, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const next = rel === '' ? entry.name : rel + '/' + entry.name;
      if (entry.isDirectory()) {
        // tmp/ holds scratch work, not source.
        if (rel === '' && entry.name === 'tmp') continue;
        walk(path.join(dir, entry.name), next);
      } else if (entry.name.endsWith('.test.mjs') && !tracked.has(next)) {
        extra.push(next);
      }
    }
  };
  walk(AGENT, '');
  return { extra: extra.sort(), tracked: tracked.size };
}

function collect() {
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

  const clamp = { maxExecuteThreshold: maxExecuteThreshold(), ratio: ratioThreshold(), rows: [] };
  if (clamp.maxExecuteThreshold && clamp.ratio.value !== undefined) {
    for (const window of WINDOWS) {
      clamp.rows.push({
        window,
        capTokens: window * clamp.maxExecuteThreshold.value / 100,
        ratioTokens: window * clamp.ratio.value / 100,
      });
    }
  }
  const reserveCap = outputReserveCap();
  const windows = reserveCap
    ? windowRows(clamp.ratio.value, reserveCap.value)
    : WINDOW_MODELS.map(([provider, model]) => ({ provider, model, error: 'OUTPUT_RESERVE_CAP_RATIO not found in the installed bundle' }));
  return { doctor, tests, totals, clamp, windows, reserveCap, discovery: untrackedTestFiles(), withTests };
}

// ------------------------------------------------------------------- print

const pad = (text, width) => String(text).padEnd(width);

function printText(data) {
  const { doctor, tests, totals, clamp, windows, reserveCap, discovery, withTests } = data;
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
    if (row.interrupted) {
      console.log(pad(row.file, 46) + pad(row.declared, 9) + pad('interrupted', 7) + pad('-', 6) + '-');
      continue;
    }
    console.log(pad(row.file, 46) + pad(row.declared, 9) + (withTests
      ? pad(row.tests === undefined ? '-' : row.tests, 7) + pad(row.pass === undefined ? '-' : row.pass, 6)
        + (row.fail === undefined ? '-' : row.fail)
      : ''));
  }
  console.log(pad('total', 46) + pad(totals.declared, 9) + (withTests
    ? pad(totals.tests, 7) + pad(totals.pass, 6) + totals.fail
    : ''));

  console.log('');
  console.log('== clamp: execute_threshold_tokens (installed Magic Context formula)');
  if (!clamp.maxExecuteThreshold) {
    console.log('MAX_EXECUTE_THRESHOLD not found in vendor/node_modules/@cortexkit/pi-magic-context/dist');
  } else if (clamp.ratio.error) {
    console.log(clamp.ratio.error);
  } else {
    console.log('MAX_EXECUTE_THRESHOLD = ' + clamp.maxExecuteThreshold.value
      + '   (' + clamp.maxExecuteThreshold.source + ')');
    console.log('execute_threshold_percentage = ' + clamp.ratio.value + '   ('
      + path.relative(AGENT, clamp.ratio.file) + ', ' + clamp.ratio.form + ')');
    console.log(pad('window', 10) + pad(clamp.maxExecuteThreshold.value + '% x window', 16)
      + Number(clamp.ratio.value) + '% x window');
    for (const row of clamp.rows) {
      console.log(pad(thousands(row.window), 10) + pad(thousands(row.capTokens), 16) + thousands(row.ratioTokens));
    }
  }

  console.log('');
  console.log('== usable window: context window minus the output reserve (installed window-geometry.ts)');
  if (reserveCap) console.log('OUTPUT_RESERVE_CAP_RATIO = ' + reserveCap.value + '   (' + reserveCap.source + ')');
  console.log(pad('model', 34) + pad('context', 11) + pad('reserve', 9) + pad('usable', 10)
    + (clamp.ratio.value === undefined ? '-' : Number(clamp.ratio.value) + '% x usable'));
  for (const row of windows) {
    if (row.error) {
      console.log(pad(row.provider + '/' + row.model, 34) + row.error);
      continue;
    }
    console.log(pad(row.provider + '/' + row.model, 34) + pad(thousands(row.context), 11)
      + pad(thousands(row.reserve), 9) + pad(thousands(row.usable), 10)
      + (row.ratioTokens === undefined ? '-' : thousands(row.ratioTokens)));
  }

  console.log('');
  console.log('== discovery: test files bare `node --test` would also run (not in the list above)');
  if (discovery.extra.length === 0) {
    console.log('  none: bare `node --test` runs exactly the ' + discovery.tracked + ' tracked files');
  } else {
    console.log('  ' + discovery.extra.length + ' untracked file(s) - bare `node --test` picks them up and can fail on them:');
    for (const file of discovery.extra) console.log('    ' + file);
    console.log('  These are operator archives, not source. Renaming them to *.test.mjs.bak (content');
    console.log('  unchanged) or moving them out of the repo makes the bare invocation match this list.');
  }

  const verdict = judge(data);
  if (verdict.interrupted.length > 0) {
    console.log('');
    console.log('== interrupted (the run did not finish, counts are unknown, not zero)');
    for (const line of verdict.interrupted) console.log('  ' + line);
  }
  if (verdict.failed) {
    console.log('');
    console.log('== failures');
    for (const line of verdict.doctorFailures) console.log('  doctor ' + line);
    for (const line of verdict.testFailures) console.log('  test ' + line);
    for (const line of verdict.selectionFailures) console.log('  tests ' + line);
    for (const line of verdict.clampFailures) console.log('  clamp ' + line);
    for (const line of verdict.windowFailures) console.log('  window ' + line);
  }
}

function main() {
  const data = collect();
  const verdict = judge(data);
  if (process.argv.includes('--json')) {
    // The verdict travels with the data and the exit code: `fail: 1` with exit 0 was the bug.
    console.log(JSON.stringify({ ...data, verdict, exit: verdict.failed ? 1 : 0 }, null, 2));
    process.exit(verdict.failed ? 1 : 0);
  }
  printText(data);
  process.exit(verdict.failed ? 1 : 0);
}

// Only run when invoked as a script: the exports above are what the test file imports.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
