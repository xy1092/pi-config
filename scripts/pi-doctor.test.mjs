import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCTOR = path.join(AGENT, 'scripts', 'pi-doctor.mjs');

// A fixture needs the configuration files, not the installed packages: npm and
// vendor are symlinked so package checks read the real versions without copying
// hundreds of megabytes.
const COPY = [
  'settings.json', 'AGENTS.md', 'APPEND_SYSTEM.md', 'models.json', 'web-search.json',
  'prompts', 'agents', 'extensions', 'memory', 'magic-context-config',
];
const LINK = ['npm', 'vendor'];

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-doctor-test-'));
  for (const rel of COPY) {
    const from = path.join(AGENT, rel);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(dir, rel), { recursive: true });
  }
  for (const rel of LINK) {
    const from = path.join(AGENT, rel);
    if (fs.existsSync(from)) fs.symlinkSync(from, path.join(dir, rel));
  }
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(args) {
  const result = spawnSync(process.execPath, [DOCTOR, ...args], { encoding: 'utf8', timeout: 120000 });
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    report = undefined;
  }
  return { ...result, report };
}

const statusOf = (report, label) => {
  const entry = report.results.find((item) => item.label === label);
  return entry ? entry.status : undefined;
};

const edit = (file, from, to) => {
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), 'fixture text to replace is missing: ' + from);
  fs.writeFileSync(file, text.replace(from, to));
};

test('--json reports a parseable result with consistent counts', () => {
  const result = run(['--json']);
  assert.ok(result.report, 'stdout is not JSON: ' + result.stderr);
  const { counts, results } = result.report;
  assert.equal(counts.PASS + counts.WARN + counts.FAIL, results.length);
  assert.equal(result.status, counts.FAIL > 0 ? 1 : 0, 'exit code must mirror whether any check failed');
  for (const entry of results) {
    assert.ok(['PASS', 'WARN', 'FAIL'].includes(entry.status), 'unexpected status ' + entry.status);
    assert.equal(typeof entry.label, 'string');
    assert.equal(typeof entry.detail, 'string');
  }
});

test('a healthy deployment passes the checks that describe documented config', () => {
  const { report } = run(['--json']);
  assert.equal(statusOf(report, 'judge config vs AGENTS.md'), 'PASS');
  assert.equal(statusOf(report, 'magic context thresholds'), 'PASS');
  assert.equal(statusOf(report, 'subagent roles'), 'PASS');
  assert.equal(statusOf(report, 'settings.json'), 'PASS');
  assert.equal(statusOf(report, 'web-search fallbackOn'), 'PASS');
  assert.equal(statusOf(report, 'web-search providers'), 'PASS');
});

test('a drifted judge model in the approval config fails the doctor', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'extensions/pi-approval/config.json'), '"model": "auto/deepseek-v4.1-flash"', '"model": "auto/gpt-6.1-sol"');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'judge config vs AGENTS.md'), 'FAIL');
  assert.equal(result.status, 1);
});

test('a drifted Magic Context threshold fails the doctor', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'magic-context-config/cortexkit/magic-context.jsonc'), '"protected_tokens": 96000', '"protected_tokens": 400000');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'magic context thresholds'), 'FAIL');
  assert.equal(result.status, 1);
});

test('an agent model missing from the registry fails the doctor', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'agents/reviewer.md'), 'model: magpie/auto/gpt-6.1-sol:high', 'model: magpie/auto/does-not-exist:high');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'FAIL');
  assert.equal(result.status, 1);
});

test('an unresolved placeholder fails the doctor', (t) => {
  const dir = fixture(t);
  fs.appendFileSync(path.join(dir, 'AGENTS.md'), '\nplaceholder {{MODEL_FAST}} left behind\n');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'placeholders resolved'), 'FAIL');
});

test('a malformed toolBudget fails the doctor', (t) => {
  const dir = fixture(t);
  edit(
    path.join(dir, 'agents/reviewer.md'),
    '"soft":200',
    '"soft":900',
  );
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'subagent roles').detail, /toolBudget\.soft/);
});

test('an invalid subagent runtime value fails the doctor', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'extensions/subagent/config.json'), '"checkpointBeforeDeadlineMs": 300000', '"checkpointBeforeDeadlineMs": 0');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent config'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'subagent config').detail, /checkpointBeforeDeadlineMs/);
});

test('an unsupported search fallback kind fails the doctor', (t) => {
  const dir = fixture(t);
  edit(
    path.join(dir, 'web-search.json'),
    '"invalid-response"\n    ]',
    '"invalid-response",\n      "empty"\n    ]',
  );
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'web-search fallbackOn'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'web-search fallbackOn').detail, /unsupported: empty/);
});

test('an unknown search provider leaves a WARN, not a FAIL', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'web-search.json'), '"anysearch"', '"no-such-provider"');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'web-search providers'), 'WARN');
});

test('an oversized APPEND_SYSTEM.md is a WARN', (t) => {
  const dir = fixture(t);
  fs.appendFileSync(path.join(dir, 'APPEND_SYSTEM.md'), '\n' + 'x'.repeat(300) + '\n');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'APPEND_SYSTEM.md budget'), 'WARN');
});

test('bad usage exits 2 and the script never calls pi list', () => {
  assert.equal(run(['--modules', 'nope']).status, 2);
  assert.equal(run(['--home']).status, 2);
  const source = fs.readFileSync(DOCTOR, 'utf8');
  // `pi list` installs missing packages on Pi 1.5.2: a doctor must never run it.
  assert.equal(/'list'/.test(source), false, 'doctor must not invoke pi list');
  assert.equal(/spawnSync\([^)]*list/.test(source), false, 'doctor must not spawn a list command');
});
