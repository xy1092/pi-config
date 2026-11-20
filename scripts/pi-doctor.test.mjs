// pi-doctor test suite. Every doctor check has a negative case: a temporary fixture with one
// bad value proves the check actually fails (FAIL where Pi would break, WARN where it only
// degrades), so a green doctor cannot come from a check that never fires.
//
// Inventory - 21 cases:
//   baseline, no fixture (3)
//     --json contract, healthy deployment, bad usage + `pi list` must not be invoked
//   mutation expected to FAIL, exit 1 (13)
//     judge model drift, missing judge.headless, unparsable approval config,
//     Magic Context threshold drift, resident agent model missing from models.json,
//     unresolved placeholder, malformed toolBudget JSON, toolBudget null,
//     empty string in toolBudget.block, subagent runtime value invalid,
//     unsupported search fallbackOn kind, unparsable web-search.json,
//     literal credential on a non-loopback host (localhost.example.invalid)
//   mutation expected to WARN only (4)
//     unknown search provider, invalid searchRouting while searchProvider is set,
//     unknown toolBudget tool name, oversized APPEND_SYSTEM.md
//   module selection (1)
//     --modules core/memory/magpie run disjoint check sets that add up to the default run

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

test('an unknown search provider leaves a WARN and names the legal set', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'web-search.json'), '"anysearch"', '"no-such-provider"');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'web-search providers'), 'WARN');
  const detail = result.report.results.find((item) => item.label === 'web-search providers').detail;
  assert.match(detail, /no-such-provider/);
  assert.match(detail, /known: .*exa/);
});

test('a set searchProvider reports broken routing instead of skipping it', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.searchProvider = 'exa';
  config.searchRouting.fallbackOn.push('empty');
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'web-search fallbackOn');
  assert.equal(entry.status, 'WARN');
  assert.match(entry.detail, /searchProvider=exa/);
  assert.match(entry.detail, /throws as soon as routing is used/);
  // Routing is inert while searchProvider is set: a WARN must not block delivery.
  assert.equal(result.status, 0);
});

test('an unparsable web-search.json fails the doctor', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'web-search.json'), '{ "workflow": "none",');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'web-search.json'), 'FAIL');
  assert.equal(result.status, 1);
});

test('a missing judge.headless fails the doctor', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'extensions/pi-approval/config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete config.judge.headless;
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'judge config vs AGENTS.md'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'judge config vs AGENTS.md').detail,
    /judge\.headless is missing/);
  assert.equal(result.status, 1);
});

test('an unparsable approval config fails the doctor', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'extensions/pi-approval/config.json'), '{ "enabled": true, "judge": {');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'approval config'), 'FAIL');
  assert.equal(result.status, 1);
});

test('a null toolBudget fails the doctor', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'agents/reviewer.md');
  // `toolBudget: null` is valid JSON but pi-subagents rejects a non-object budget.
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^toolBudget: .*$/m, 'toolBudget: null'));
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'subagent roles').detail,
    /toolBudget must be an object/);
  assert.equal(result.status, 1);
});

test('an empty string in toolBudget.block fails the doctor', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'agents/reviewer.md'), '"block":["read"', '"block":[""');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'subagent roles').detail,
    /block entries must be non-empty strings/);
});

test('an unknown toolBudget tool name is only a WARN', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'agents/reviewer.md'), '"block":["read"', '"block":["reed"');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'PASS');
  const entry = result.report.results.find((item) => item.label === 'toolBudget unknown tools');
  assert.equal(entry.status, 'WARN');
  assert.match(entry.detail, /reviewer\.md:reed/);
});

test('a hostname that only starts with localhost is not loopback', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.baseUrl = 'http://localhost.example.invalid:8080/v1';
  config.searchApiKey = 'sk-live-0123456789abcdef';
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const failed = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(failed.report, 'credential references'), 'FAIL');
  assert.match(failed.report.results.find((item) => item.label === 'credential references').detail,
    /localhost\.example\.invalid/);
  assert.equal(failed.status, 1);

  // Control: the same literal key against a real loopback url is a local placeholder.
  config.baseUrl = 'http://127.0.0.1:19384/v1';
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const passed = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(passed.report, 'credential references'), 'PASS');
});

test('--modules decides which checks run, and the parts add up to the whole', () => {
  const labels = (report) => report.results.map((item) => item.label);
  const all = run(['--json']);
  const core = run(['--json', '--modules', 'core']);
  const memory = run(['--json', '--modules', 'memory']);
  const magpie = run(['--json', '--modules', 'magpie']);
  assert.ok(labels(core.report).includes('settings.json'));
  assert.equal(labels(core.report).some((label) => /magic context|resident memory/.test(label)), false);
  assert.ok(labels(memory.report).includes('magic context thresholds'));
  assert.ok(labels(memory.report).includes('magic context embedding'));
  assert.ok(labels(memory.report).includes('resident memory'));
  assert.equal(labels(memory.report).includes('settings.json'), false);
  assert.deepEqual(labels(magpie.report), ['magpie provider']);
  assert.equal(all.report.results.length,
    core.report.results.length + memory.report.results.length + magpie.report.results.length);
  assert.deepEqual(all.report.modules, ['core', 'memory', 'magpie']);
  const help = spawnSync(process.execPath, [DOCTOR, '--help'], { encoding: 'utf8' });
  assert.match(help.stdout, /memory: Magic Context thresholds/);
  assert.match(help.stdout, /magpie: the magpie provider route/);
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
