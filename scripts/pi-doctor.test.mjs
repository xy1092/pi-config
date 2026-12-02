// pi-doctor test suite. Every doctor check has a negative case: a temporary fixture with one
// bad value proves the check actually fails (FAIL where Pi would break, WARN where it only
// degrades), so a green doctor cannot come from a check that never fires.
//
// Counts are deliberately absent: a hand-maintained total rotted every time a case was added.
// `node scripts/pi-doc-numbers.mjs` executes this file and prints the number the docs quote.
//
// What the cases cover:
//   baseline, no fixture (3)
//     --json contract, healthy deployment, bad usage + `pi list` must not be invoked
//   mutation expected to FAIL, exit 1
//     judge model drift, missing judge.headless, unparsable approval config,
//     Magic Context threshold drift, resident agent model missing from models.json,
//     an agentOverrides model missing from models.json, a role with neither a
//     model: line nor an agentOverrides entry,
//     unresolved placeholder, malformed toolBudget JSON, toolBudget null,
//     empty string in toolBudget.block, subagent runtime value invalid,
//     unsupported search fallbackOn kind, unparsable web-search.json,
//     literal key on a non-loopback host (localhost.example.invalid),
//     vendor dependency declared but not installed, an invalid PI_RESIDENT_MEMORY_BUDGET,
//     a role whose name: does not match its file name, a settings.extensions path that
//     no longer exists, an unloadable resident-memory core module, a resident budget
//     below the frame
//   mutation expected to WARN only
//     unknown toolBudget tool name, oversized APPEND_SYSTEM.md, a stopped embedding unit,
//     a credentialed loopback embedding URL (redacted, never echoed)
//   positive/negative pairs
//     local embedding reports the live dimension; the resident canary separates empty
//     (WARN) from disabled (PASS); truncation reports the omitted line count (PASS);
//     a loopback literal key stays a placeholder; every control that must still PASS
//   review matrices - one case per review item, named after the item
//     F4-F10 from the first independent review (JSON strictness, provider lists, redaction,
//     probe redirects, vendor ranges/lock file, extensions paths, role descriptions);
//     C2/C4-C7 from the later rounds (same checks, the shapes that still leaked: a space
//     inside userinfo, a query with no host, `>=9.0.0 <10.0.0` against an installed
//     `0.49.12`, `description: |` with an empty block, `description:` plus an indented body)
//   module selection (1)
//     --modules core/memory/magpie run disjoint check sets that add up to the default run

import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { verifyIdentity } from './pi-knowledge-identity.mjs';
import { summarizeRequest, observeContracts } from './pi-runtime-probe.mjs';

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

// Every run points the embedding probe at a closed port unless a test overrides it: the
// doctor must not depend on the real embedding unit being up to produce a stable report.
const CLOSED_EMBEDDING = 'http://127.0.0.1:1/v1/embeddings';

const reportOf = (stdout) => {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
};

// Async twin of run(): a stub HTTP server lives in this process, and spawnSync would
// block this event loop, so the child could never get an answer.
async function runAsync(args, env = {}) {
  const options = {
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, PI_DOCTOR_EMBEDDING_URL: CLOSED_EMBEDDING, ...env },
  };
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [DOCTOR, ...args], options);
    return { status: 0, stdout, stderr, report: reportOf(stdout) };
  } catch (error) {
    const stdout = String(error.stdout || '');
    return { status: typeof error.code === 'number' ? error.code : 1, stdout, stderr: String(error.stderr || ''), report: reportOf(stdout) };
  }
}

function run(args, env = {}) {
  const result = spawnSync(process.execPath, [DOCTOR, ...args], {
    encoding: 'utf8', timeout: 120000,
    env: { ...process.env, PI_DOCTOR_EMBEDDING_URL: CLOSED_EMBEDDING, ...env },
  });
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

test('knowledge identity detects a bare upstream package and a changed artifact', (t) => {
  const dir = fs.mkdtempSync(path.join(os.homedir(), 'tmp/pi-identity-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const installed = path.join(AGENT, 'npm/node_modules/pi-knowledge');
  for (const rel of ['dist', 'src', 'package.json']) {
    fs.cpSync(path.join(installed, rel), path.join(dir, rel), { recursive: true });
  }
  assert.equal(verifyIdentity(AGENT, dir).ok, true);
  fs.appendFileSync(path.join(dir, 'dist/index.js'), '\n// drift\n');
  assert.equal(verifyIdentity(AGENT, dir).kind, 'drifted');
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  pkg.dependencies['tree-sitter-qmljs'] = '0.3.1';
  delete pkg.optionalDependencies['tree-sitter-qmljs'];
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg));
  assert.equal(verifyIdentity(AGENT, dir).kind, 'upstream-unpatched');
  assert.equal(verifyIdentity(AGENT, path.join(dir, 'missing')).ok, false);
});

test('runtime probe emits only request statistics and requires explicit opt-in', () => {
  const secret = 'synthetic-private-prompt-and-key';
  const row = { messages: [{ role: 'system', content: secret + ' PI_RUNTIME_SYNTHETIC_RESIDENT_7319' }],
    tools: [{ type: 'function', function: { name: 'synthetic_tool', description: secret,
      parameters: { type: 'object' } } }], api_key: secret };
  const summary = summarizeRequest(row, 1024);
  assert.equal(summary.residentMarker, true);
  assert.equal(summary.requestBytes, 1024);
  assert.equal(summary.tools[0].name, 'synthetic_tool');
  assert.ok(summary.toolBytes > 0);
  assert.ok(!JSON.stringify(summary).includes(secret));
  const result = spawnSync(process.execPath, [path.join(AGENT, 'scripts/pi-runtime-probe.mjs')], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Default: no process, no files, no model request/);
  assert.doesNotMatch(result.stdout, /"requests"/);
});

test('runtime probe checks shared budget/depth/extension boundaries and labels child evidence pending', async () => {
  const result = await observeContracts(path.join(os.homedir(), 'tmp'));
  assert.equal(result.budget.atHardAllowed, true);
  assert.equal(result.budget.overHardBlocked, true);
  assert.equal(result.budget.outcome, 'hard-blocked');
  assert.equal(result.depth.blocked, true);
  assert.equal(result.extensionPlan.defaultAmbientAllowed, true);
  assert.equal(result.extensionPlan.explicitEmptyDisablesAmbient, true);
  assert.match(result.foreground, /TODO/);
  assert.match(result.background, /TODO/);
});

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
  assert.equal(statusOf(report, 'permission system'), 'PASS');
  assert.equal(statusOf(report, 'permission rules'), 'PASS');
  assert.equal(statusOf(report, 'bwrap sandbox'), 'PASS');
  assert.equal(statusOf(report, 'pi-codex-exec'), 'PASS');
  assert.equal(statusOf(report, 'pdf parse service'), 'PASS');
  assert.equal(statusOf(report, 'AGENTS.md budget'), 'PASS');
  assert.equal(statusOf(report, 'APPEND_SYSTEM.md budget'), 'PASS');
  assert.equal(statusOf(report, 'magic context thresholds'), 'PASS');
  assert.equal(statusOf(report, 'magic context model thinking'), 'PASS');
  assert.equal(statusOf(report, 'subagent roles'), 'PASS');
  assert.equal(statusOf(report, 'settings.json'), 'PASS');
  assert.equal(statusOf(report, 'web-search fallbackOn'), 'PASS');
  assert.equal(statusOf(report, 'web-search providers'), 'PASS');
});

// The permission gate replaced the archived pi-approval on 2026-12-02. These are the shapes that
// silently turn the gate off: a missing shell adapter, a missing permission block, a config the
// extension cannot parse at all, and a package that is not installed.
test('a permission config without shellTools.exec_command fails the doctor', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'extensions/pi-permission-system/config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete config.shellTools.exec_command;
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'permission system');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /shellTools\.exec_command is missing/);
  assert.equal(result.status, 1);
});

test('a permission config with no permission block fails the doctor', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'extensions/pi-permission-system/config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete config.permission;
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'permission system');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /permission block is missing/);
  assert.equal(result.status, 1);
});

test('the permission rule summary reports the write_stdin gate and the path_write count', () => {
  // Reported instead of judged: `write_stdin: ask` is a real decision point for an interactive
  // shell, and a summary that hides it makes the gate look wider than it is.
  const { report } = run(['--json']);
  const entry = report.results.find((item) => item.label === 'permission rules');
  assert.equal(entry.status, 'PASS');
  assert.match(entry.detail, /write_stdin=ask/);
  assert.match(entry.detail, /path_write=\d+ rule\(s\)/);
});

test('a drifted Magic Context threshold fails the doctor', (t) => {
  const dir = fixture(t);
  // The 2026-12-02 slimming pinned the injection budget at 3000 tokens; a silent climb back to
  // the old 16000 changes what every turn costs, which is the whole point of pinning it.
  edit(path.join(dir, 'magic-context-config/cortexkit/magic-context.jsonc'), '"injection_budget_tokens": 3000', '"injection_budget_tokens": 9000');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'magic context thresholds'), 'FAIL');
  assert.equal(result.status, 1);
});

test('a Magic Context dreamer that was switched back on fails the doctor', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'magic-context-config/cortexkit/magic-context.jsonc'), '"disable": true', '"disable": false');
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'magic context thresholds');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /dreamer\.disable = false \(expected true\)/);
  assert.equal(result.status, 1);
});

test('a Magic Context fallback level the model does not support is a WARN that lists the valid levels', (t) => {
  // The historical drift: `magpie/deepseek/deepseek-v4-pro` maps medium to null, so a medium
  // fallback was a silent no-op. A fallback only matters when the primary fails, so this stays a
  // WARN and the doctor still exits 0 - but the detail has to name a level that would work.
  const dir = fixture(t);
  const file = path.join(dir, 'magic-context-config/cortexkit/magic-context.jsonc');
  edit(file, '"model": "magpie/deepseek/deepseek-v4-pro",\n          "thinking_level": "high"',
    '"model": "magpie/deepseek/deepseek-v4-pro",\n          "thinking_level": "medium"');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'magic context model thinking'), 'WARN');
  const detail = result.report.results.find((item) => item.label === 'magic context model thinking').detail;
  assert.match(detail, /thinking medium has no effect on magpie\/deepseek\/deepseek-v4-pro/);
  assert.match(detail, /supported: off\/low\/high\/max/);
  assert.equal(result.status, 0, 'an unsupported fallback level must not fail the deployment');
});

test('a Magic Context fallback model missing from the registry is reported, not guessed', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'magic-context-config/cortexkit/magic-context.jsonc'),
    '"model": "magpie/deepseek/deepseek-v4-pro",',
    '"model": "magpie/deepseek/does-not-exist",');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'magic context model thinking'), 'WARN');
  assert.match(result.report.results.find((item) => item.label === 'magic context model thinking').detail,
    /model not in models\.json: magpie\/deepseek\/does-not-exist/);
});

test('an agent model missing from the registry fails the doctor', (t) => {
  const dir = fixture(t);
  // Role files no longer pin a model (all five roles resolve through settings.agentOverrides),
  // so the model: line path is exercised by removing the override that would win over it.
  const settingsFile = path.join(dir, 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  delete settings.subagents.agentOverrides.analyze;
  fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n');
  const file = path.join(dir, 'agents/analyze.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8')
    .replace(/^(name: analyze)$/m, '$1\nmodel: magpie/auto/does-not-exist'));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'subagent roles');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /model not in models\.json: magpie\/auto\/does-not-exist/);
  assert.equal(result.status, 1);
});

test('a role model missing from the registry in settings.agentOverrides fails the doctor', (t) => {
  const dir = fixture(t);
  // pi 会重写 settings.json 的排版，按 JSON 结构改而不是匹配字面量
  const file = path.join(dir, 'settings.json');
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  settings.subagents.agentOverrides.review.model = 'magpie/auto/does-not-exist';
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'subagent roles').detail,
    /model not in models\.json: magpie\/auto\/does-not-exist/);
  assert.equal(result.status, 1);
});

test('a role with no model: line and no agentOverrides entry fails the doctor', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'settings.json');
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete settings.subagents.agentOverrides.explore;
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'subagent roles').detail,
    /no model: line and no subagents\.agentOverrides\.explore\.model/);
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
    path.join(dir, 'agents/review.md'),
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
    '"domain-miss"\n    ]',
    '"domain-miss",\n      "no-such-fallback"\n    ]',
  );
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'web-search fallbackOn'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'web-search fallbackOn').detail, /unsupported: no-such-fallback/);
});

test('an unknown search provider fails on the installed version', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'web-search.json'), '"anysearch"', '"no-such-provider"');
  const result = run(['--json', '--agent-dir', dir]);
  // pi-web-access@0.44.0 throws while loading the config (`normalizeResolvedProviderList`:
  // "contains an invalid provider"), so this is a load failure, not a forward-compatibility
  // note. The detail still names the legal set read from the installed source.
  assert.equal(statusOf(result.report, 'web-search providers'), 'FAIL');
  const detail = result.report.results.find((item) => item.label === 'web-search providers').detail;
  assert.match(detail, /no-such-provider/);
  assert.match(detail, /known: .*exa/);
  assert.equal(result.status, 1);
});

test('a set searchProvider does not bypass routing validation', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.searchProvider = 'exa';
  config.searchRouting.fallbackOn.push('no-such-fallback');
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'web-search fallbackOn');
  // `searchProvider` only decides which routing is USED (getConfiguredSearchRouting); the
  // loader still normalises and validates searchRouting on every load, so this is a FAIL.
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /searchProvider=exa/);
  assert.match(entry.detail, /does not skip this validation/);
  assert.equal(result.status, 1);
});

test('an unparsable web-search.json fails the doctor', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'web-search.json'), '{ "workflow": "none",');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'web-search.json'), 'FAIL');
  assert.equal(result.status, 1);
});

test('a permission config with an empty commandArgument fails the doctor', (t) => {
  // The shell adapter is what tells the gate which argument holds the command; an empty name
  // would make every rule match against nothing and quietly allow everything.
  const dir = fixture(t);
  const file = path.join(dir, 'extensions/pi-permission-system/config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.shellTools.exec_command.commandArgument = '';
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'permission system');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /commandArgument names no argument/);
  assert.equal(result.status, 1);
});

test('an unparsable permission config fails the doctor', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'extensions/pi-permission-system/config.json'), '{ "permission": {');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'permission system'), 'FAIL');
  assert.equal(result.status, 1);
});

test('a missing pi-codex-exec fails the doctor', (t) => {
  // The extension lives outside the agent dir, under $HOME/.pi/vendor, and registers the only
  // shell tools this deployment has: a missing copy means exec_command has no provider at all.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-doctor-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const result = run(['--json', '--home', home]);
  const entry = result.report.results.find((item) => item.label === 'pi-codex-exec');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /exec_command\/pty_session\/write_stdin have no provider/);
  assert.equal(result.status, 1);
});

test('a pi-codex-exec without the native zigpty addon fails the doctor', (t) => {
  // Importing zigpty succeeds even when no prebuild matches: the failure only shows up when a
  // PTY is opened. The doctor therefore checks `hasNative` from a copy with a broken prebuild.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-doctor-home-'));
  const vendor = path.join(home, '.pi/vendor/pi-codex-exec');
  fs.mkdirSync(path.join(vendor, 'node_modules/zigpty/dist'), { recursive: true });
  fs.writeFileSync(path.join(vendor, 'package.json'),
    JSON.stringify({ name: 'pi-codex-exec', version: '1.4.0' }));
  fs.writeFileSync(path.join(vendor, 'node_modules/zigpty/dist/index.mjs'),
    'export const hasNative = false;\n');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const result = run(['--json', '--home', home]);
  const entry = result.report.results.find((item) => item.label === 'pi-codex-exec');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /hasNative=false/);
  assert.equal(result.status, 1);
});

test('a stopped PDF parse service is a WARN and a remote one is refused', (t) => {
  // The unit only speeds up fetch_content; Pi keeps working without it. A non-loopback
  // endpoint is different: the doctor must refuse to probe it instead of shipping a request.
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.pdf.endpointUrl = 'http://127.0.0.1:1/parse';
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const stopped = run(['--json', '--agent-dir', dir]);
  const entry = stopped.report.results.find((item) => item.label === 'pdf parse service');
  assert.equal(entry.status, 'WARN');
  assert.match(entry.detail, /no answer from/);
  assert.equal(stopped.status, 0, 'a stopped parse unit must not fail the deployment');

  config.pdf.endpointUrl = 'http://pdf.example.invalid/parse';
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const remote = run(['--json', '--agent-dir', dir]);
  const refused = remote.report.results.find((item) => item.label === 'pdf parse service');
  assert.equal(refused.status, 'FAIL');
  assert.match(refused.detail, /refusing to probe a non-loopback endpoint/);
  assert.equal(remote.status, 1);
});

test('a null toolBudget fails the doctor', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'agents/review.md');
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
  edit(path.join(dir, 'agents/review.md'), '"block":["read"', '"block":[""');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'subagent roles').detail,
    /block entries must be non-empty strings/);
});

test('an unknown toolBudget tool name is only a WARN', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'agents/review.md'), '"block":["read"', '"block":["reed"');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'subagent roles'), 'PASS');
  const entry = result.report.results.find((item) => item.label === 'toolBudget unknown tools');
  assert.equal(entry.status, 'WARN');
  assert.match(entry.detail, /review\.md:reed/);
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
  assert.equal(labels(memory.report).includes('settings.json'), false);
  assert.ok(labels(memory.report).includes('resident memory canary'));
  assert.ok(labels(memory.report).includes('local embedding'));
  assert.ok(labels(core.report).includes('role files'));
  assert.equal(labels(core.report).includes('local embedding'), false);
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
  // Measured in bytes against a 6000 B budget: append well past it rather than assuming the
  // fixture starts close to the limit.
  fs.appendFileSync(path.join(dir, 'APPEND_SYSTEM.md'), '\n' + 'x'.repeat(2000) + '\n');
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'APPEND_SYSTEM.md budget');
  assert.equal(entry.status, 'WARN');
  assert.match(entry.detail, / B > 6000 B/);
  assert.equal(result.status, 0, 'an oversized prompt is a cost problem, not a broken deployment');
});

test('an oversized AGENTS.md is a WARN of its own', (t) => {
  // The two prompts have separate budgets and separate lines: a shared check used to report only
  // the APPEND_SYSTEM.md number even when AGENTS.md was the file that grew.
  const dir = fixture(t);
  fs.appendFileSync(path.join(dir, 'AGENTS.md'), '\n- ' + 'y'.repeat(2000) + '\n');
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'AGENTS.md budget');
  assert.equal(entry.status, 'WARN');
  assert.match(entry.detail, / B > 2500 B/);
  assert.equal(statusOf(result.report, 'APPEND_SYSTEM.md budget'), 'PASS',
    'the other prompt must keep its own verdict');
});

test('bad usage exits 2 and the script never calls pi list', () => {
  assert.equal(run(['--modules', 'nope']).status, 2);
  assert.equal(run(['--home']).status, 2);
  const source = fs.readFileSync(DOCTOR, 'utf8');
  // `pi list` installs missing packages on Pi 1.5.2: a doctor must never run it.
  assert.equal(/'list'/.test(source), false, 'doctor must not invoke pi list');
  assert.equal(/spawnSync\([^)]*list/.test(source), false, 'doctor must not spawn a list command');
});

// ---------------------------------------------------------------- new checks

/** An HTTP stub standing in for the local embedding unit. */
async function stubEmbedding(t, body) {
  const server = http.createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port + '/v1/embeddings';
}

test('a stopped embedding unit is a WARN, not a failure', () => {
  const result = run(['--json', '--modules', 'memory']);
  const entry = result.report.results.find((item) => item.label === 'local embedding');
  assert.equal(entry.status, 'WARN');
  assert.match(entry.detail, /may simply not be running/);
  assert.equal(result.status, 0, 'a stopped optional unit must not fail the doctor');
});

test('a live embedding unit reports its dimension', async (t) => {
  const url = await stubEmbedding(t, { data: [{ embedding: new Array(384).fill(0) }] });
  const result = await runAsync(['--json', '--modules', 'memory'], { PI_DOCTOR_EMBEDDING_URL: url });
  const entry = result.report.results.find((item) => item.label === 'local embedding');
  assert.equal(entry.status, 'PASS');
  assert.match(entry.detail, /dimension=384/);
});

test('an embedding unit that answers without vectors fails', async (t) => {
  const url = await stubEmbedding(t, { data: [] });
  const result = await runAsync(['--json', '--modules', 'memory'], { PI_DOCTOR_EMBEDDING_URL: url });
  const entry = result.report.results.find((item) => item.label === 'local embedding');
  // F7: a unit that answers 200 with no vector used to be a WARN. Magic Context then falls
  // back to keyword-only search silently, so the check has to fail.
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /without an embedding array/);
  assert.equal(result.status, 1);
});

test('a vendor dependency that is declared but not installed fails', (t) => {
  const dir = fixture(t);
  const link = path.join(dir, 'vendor');
  fs.rmSync(link);
  fs.mkdirSync(path.join(link, 'node_modules', '@cortexkit', 'pi-magic-context'), { recursive: true });
  fs.writeFileSync(path.join(link, 'package.json'), JSON.stringify({
    dependencies: { '@cortexkit/pi-magic-context': '^0.49.12', 'pi-ghost': '^9.9.9' },
  }));
  fs.writeFileSync(path.join(link, 'node_modules', '@cortexkit', 'pi-magic-context', 'package.json'),
    JSON.stringify({ name: '@cortexkit/pi-magic-context', version: '0.49.12' }));
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'vendor packages'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'vendor packages').detail,
    /pi-ghost is declared but not installed/);
  assert.equal(result.status, 1);
});

test('an empty RESIDENT.md warns and the disabled switch passes', (t) => {
  const dir = fixture(t);
  // The shipped RESIDENT.md carries real preferences, so the fixture has to empty it first.
  fs.writeFileSync(path.join(dir, 'memory/RESIDENT.md'), '');
  assert.equal(fs.statSync(path.join(dir, 'memory/RESIDENT.md')).size, 0);
  const empty = run(['--json', '--agent-dir', dir]);
  const entry = empty.report.results.find((item) => item.label === 'resident memory canary');
  assert.equal(entry.status, 'WARN');
  assert.match(entry.detail, /is empty; nothing is injected/);

  const disabled = run(['--json', '--agent-dir', dir], { PI_RESIDENT_MEMORY_OFF: '1' });
  const off = disabled.report.results.find((item) => item.label === 'resident memory canary');
  assert.equal(off.status, 'PASS');
  assert.match(off.detail, /disabled \(PI_RESIDENT_MEMORY_OFF=1\)/);
});

test('a truncated resident memory reports how many lines are omitted', (t) => {
  const dir = fixture(t);
  const lines = Array.from({ length: 400 }, (_, index) => '- 第 ' + index + ' 条偏好，用来把预算撑爆');
  fs.writeFileSync(path.join(dir, 'memory/RESIDENT.md'), lines.join('\n') + '\n');
  const result = run(['--json', '--agent-dir', dir], { PI_RESIDENT_MEMORY_BUDGET: '800' });
  const entry = result.report.results.find((item) => item.label === 'resident memory canary');
  assert.equal(entry.status, 'PASS');
  assert.match(entry.detail, /line\(s\) omitted/);
  // Only counts, never the memory body.
  assert.doesNotMatch(entry.detail, /第 0 条偏好/);
});

test('an invalid resident memory budget fails instead of silently falling back', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'memory/RESIDENT.md'), '- 中文回复\n');
  const result = run(['--json', '--agent-dir', dir], { PI_RESIDENT_MEMORY_BUDGET: '5k' });
  assert.equal(statusOf(result.report, 'resident memory canary'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'resident memory canary').detail,
    /PI_RESIDENT_MEMORY_BUDGET/);
  assert.equal(result.status, 1);
});

test('a role whose name: does not match its file name fails', (t) => {
  const dir = fixture(t);
  edit(path.join(dir, 'agents/review.md'), 'name: review', 'name: verifier');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'role files'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'role files').detail,
    /name: verifier does not match the file name review/);
});

test('a settings.extensions path that no longer exists fails', (t) => {
  const dir = fixture(t);
  // The shipped settings point at ~/.pi/agent/..., which resolves against the real home
  // even for a fixture, so the negative case rewrites one entry to a path that cannot exist.
  edit(path.join(dir, 'settings.json'), '+~/.pi/agent/extensions/resident-memory.ts',
    '+~/.pi/agent/extensions/ghost-extension.ts');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'extensions paths'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'extensions paths').detail,
    /ghost-extension\.ts/);
});

test('an unloadable resident-memory core module fails the canary', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'extensions/resident-memory/core.ts'), 'export const broken = ;\n');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'resident memory canary'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'resident memory canary').detail,
    /cannot load .*extensions\/resident-memory\/core\.ts/);
});

test('a resident memory budget below the frame injects nothing, and the doctor fails', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'memory/RESIDENT.md'), '- 中文回复\n');
  // Negative case for the frame boundary: an 85-character frame used to be emitted even
  // though the configured budget was 1.
  for (const budget of ['1', '3']) {
    const result = run(['--json', '--agent-dir', dir], { PI_RESIDENT_MEMORY_BUDGET: budget });
    const entry = result.report.results.find((item) => item.label === 'resident memory canary');
    assert.equal(entry.status, 'FAIL', 'budget ' + budget + ' must not look healthy');
    assert.match(entry.detail, /frame-too-big/);
  }
  // Control: a budget that fits the frame still passes and reports the body budget.
  const ok = run(['--json', '--agent-dir', dir], { PI_RESIDENT_MEMORY_BUDGET: '600' });
  assert.equal(statusOf(ok.report, 'resident memory canary'), 'PASS');
});

// ------------------------------------------------- BLOCKER matrix (independent review F4-F10)
//
// One test per review item. Each one mutates a fixture into the exact shape the reviewer
// produced and asserts the doctor responds with the status Pi would actually produce:
// FAIL when the installed package throws or skips the role, PASS only where the code proves
// the value is harmless.

const EXTENSION_ENTRY = '+~/.pi/agent/extensions/rtk.ts';

/** Rewrite settings.extensions through JSON so a fixture path is never hard-coded. */
function rewriteExtensions(dir, mapEntry) {
  const file = path.join(dir, 'settings.json');
  const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  settings.extensions = settings.extensions.map((entry) => mapEntry(entry));
  fs.writeFileSync(file, JSON.stringify(settings, null, 2));
}

// F4: both files are read with JSON.parse by the packages that own them, so JSONC leniency
// (trailing commas) and a non-object root are load failures.
test('F4: a trailing comma in web-search.json fails instead of being accepted as JSONC', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  edit(file, '"allowRanges": ["198.18.0.0/16"]', '"allowRanges": ["198.18.0.0/16"],');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'web-search.json'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'web-search.json').detail, /not strict JSON/);
  assert.equal(result.status, 1);
});

test('F4: a trailing comma in the permission config fails', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'extensions/pi-permission-system/config.json');
  edit(file, '"workdirArgument": "workdir"\n    }', '"workdirArgument": "workdir",\n    }');
  const result = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(result.report, 'permission system'), 'FAIL');
  assert.match(result.report.results.find((item) => item.label === 'permission system').detail, /not strict JSON/);
  assert.equal(result.status, 1);
});

test('F4: an array root fails in both strict-JSON configs', (t) => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'web-search.json'), '[]');
  fs.writeFileSync(path.join(dir, 'extensions/pi-permission-system/config.json'), '[]');
  const result = run(['--json', '--agent-dir', dir]);
  const web = result.report.results.find((item) => item.label === 'web-search.json');
  const permission = result.report.results.find((item) => item.label === 'permission system');
  assert.equal(web.status, 'FAIL');
  assert.match(web.detail, /root value must be a JSON object, got an array/);
  assert.equal(permission.status, 'FAIL');
  assert.match(permission.detail, /root value must be a JSON object, got an array/);
  assert.equal(result.status, 1);
});

test('F5: an illegal useCurrentModel fails even with a searchProvider set', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.searchProvider = 'exa';
  config.searchRouting.useCurrentModel = 'yes';
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'web-search useCurrentModel');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /must be a boolean/);
  assert.equal(result.status, 1);
});

test('F5: an illegal fallbackOn without a searchProvider still fails, with no bypass note', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete config.searchProvider;
  config.searchRouting.fallbackOn.push('no-such-fallback');
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'web-search fallbackOn');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /unsupported: no-such-fallback/);
  assert.doesNotMatch(entry.detail, /searchProvider=/, 'no bypass note when no provider is set');
});

test('F6: a four-character literal key on a non-loopback host fails', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.baseUrl = 'http://localhost.example.invalid:8080/v1';
  config.searchApiKey = 'abcd';
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'credential references');
  assert.equal(entry.status, 'FAIL', 'a 4-character key is still a secret');
  assert.match(entry.detail, /localhost\.example\.invalid/);
  assert.match(entry.detail, /length 4 is not a signal/);
  assert.equal(result.status, 1);

  // Control: the same short value against loopback stays a local placeholder.
  config.baseUrl = 'http://127.0.0.1:19384/v1';
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const ok = run(['--json', '--agent-dir', dir]);
  assert.equal(statusOf(ok.report, 'credential references'), 'PASS');
});

/** F7 helper: a stub embedding unit that also counts how many requests it received. */
async function stubCountingEmbedding(t, body) {
  let received = 0;
  const server = http.createServer((request, response) => {
    received += 1;
    request.resume();
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { port: server.address().port, requests: () => received };
}

test('F7: a one-dimension vector fails', async (t) => {
  const url = await stubEmbedding(t, { data: [{ embedding: [0.5] }] });
  const result = await runAsync(['--json', '--modules', 'memory'], { PI_DOCTOR_EMBEDDING_URL: url });
  const entry = result.report.results.find((item) => item.label === 'local embedding');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /dimension=1 but the model publishes 384/);
  assert.equal(result.status, 1);
});

test('F7: a vector of 384 strings fails', async (t) => {
  const url = await stubEmbedding(t, { data: [{ embedding: new Array(384).fill('0.1') }] });
  const result = await runAsync(['--json', '--modules', 'memory'], { PI_DOCTOR_EMBEDDING_URL: url });
  const entry = result.report.results.find((item) => item.label === 'local embedding');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /are not finite numbers/);
});

test('F7: a non-loopback probe fails and sends no request at all', async (t) => {
  const stub = await stubCountingEmbedding(t, { data: [{ embedding: new Array(384).fill(0) }] });
  // 0.0.0.0 is not loopback under the review's definition, and on Linux it would still reach
  // the stub if the doctor did not refuse first - so requests()===0 is real proof.
  const url = 'http://0.0.0.0:' + stub.port + '/v1/embeddings';
  const result = await runAsync(['--json', '--modules', 'memory'], { PI_DOCTOR_EMBEDDING_URL: url });
  const entry = result.report.results.find((item) => item.label === 'local embedding');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /refusing to probe a non-loopback endpoint/);
  assert.match(entry.detail, /no request was sent/);
  assert.equal(stub.requests(), 0, 'the doctor must not POST to a non-loopback endpoint');
  assert.equal(result.status, 1);
});

test('F7: userinfo in the URL is redacted, never echoed', async (t) => {
  const stub = await stubCountingEmbedding(t, { data: [{ embedding: new Array(384).fill(0) }] });
  const fake = 'hunter2-not-a-real-secret';
  // (a) non-loopback: FAIL path, the URL is only ever printed redacted.
  const remote = 'http://user:' + fake + '@0.0.0.0:' + stub.port + '/v1/embeddings';
  const failed = await runAsync(['--json', '--modules', 'memory'], { PI_DOCTOR_EMBEDDING_URL: remote });
  assert.equal(statusOf(failed.report, 'local embedding'), 'FAIL');
  assert.equal(failed.stdout.includes(fake), false, 'the userinfo value must not appear in --json');
  assert.equal(failed.stderr.includes(fake), false, 'the userinfo value must not appear on stderr');
  assert.equal(stub.requests(), 0);

  // (b) loopback with userinfo: fetch() rejects such a URL and quotes it back, so the WARN
  // detail has to be redacted too.
  const local = 'http://user:' + fake + '@127.0.0.1:' + stub.port + '/v1/embeddings';
  const warned = await runAsync(['--json', '--modules', 'memory'], { PI_DOCTOR_EMBEDDING_URL: local });
  const entry = warned.report.results.find((item) => item.label === 'local embedding');
  assert.ok(['WARN', 'FAIL'].includes(entry.status));
  assert.equal(warned.stdout.includes(fake), false, 'the userinfo value must not appear in --json');
  assert.equal(entry.detail.includes(fake), false, 'the detail must not echo userinfo: ' + entry.detail);
});

// F8: the installed vendor version must match BOTH the declared range and package-lock.json.
function fakeVendor(dir, options) {
  const vendor = path.join(dir, 'vendor');
  fs.rmSync(vendor, { force: true, recursive: true });
  const name = '@cortexkit/pi-magic-context';
  const pkgDir = path.join(vendor, 'node_modules', name);
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(vendor, 'package.json'), options.manifest
    || JSON.stringify({ dependencies: { [name]: '^0.49.12' } }));
  if (options.lock !== null) {
    fs.writeFileSync(path.join(vendor, 'package-lock.json'), options.lock
      || JSON.stringify({ lockfileVersion: 3, packages: { ['node_modules/' + name]: { version: '0.49.12' } } }));
  }
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version: options.installed }));
  return vendor;
}

test('F8: an installed vendor version that disagrees with the lock file fails', (t) => {
  const dir = fixture(t);
  fakeVendor(dir, { installed: '0.48.0' });
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'vendor packages');
  assert.equal(entry.status, 'FAIL', '0.48.0 must not pass while the lock file records 0.49.12');
  assert.match(entry.detail, /does not satisfy declared \^0\.49\.12/);
  assert.match(entry.detail, /package-lock\.json records 0\.49\.12/);
  assert.equal(result.status, 1);
});

test('F8: a broken vendor manifest fails instead of warning', (t) => {
  const dir = fixture(t);
  fakeVendor(dir, { installed: '0.49.12', manifest: '{ "dependencies": ' });
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'vendor packages');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /vendor\/package\.json is unusable/);
});

test('F8: a vendor manifest with no dependencies fails', (t) => {
  const dir = fixture(t);
  fakeVendor(dir, { installed: '0.49.12', manifest: JSON.stringify({ dependencies: {} }) });
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'vendor packages');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /declares no dependencies/);
});

// F9: settings.extensions entries must name a real extension entry point.
test('F9: an empty settings.extensions entry fails', (t) => {
  const dir = fixture(t);
  rewriteExtensions(dir, (entry) => (entry === EXTENSION_ENTRY ? '' : entry));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'extensions paths');
  assert.equal(entry.status, 'FAIL', 'an empty string is not a valid loaded path');
  assert.match(entry.detail, /empty string entry/);
  assert.equal(result.status, 1);
});

test('F9: a settings.extensions entry that resolves to the agent dir fails', (t) => {
  const dir = fixture(t);
  rewriteExtensions(dir, (entry) => (entry === EXTENSION_ENTRY ? dir : entry));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'extensions paths');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /resolves to the agent directory itself/);
});

// F10: pi-subagents skips a role whose frontmatter has no description
// (src/agents/agents.js:1915: `if (!frontmatter.name || !frontmatter.description) continue;`).
test('F10: a role file without description fails', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'agents/review.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^description: .*$/m, ''));
  const result = run(['--json', '--agent-dir', dir]);
  const entry = result.report.results.find((item) => item.label === 'role files');
  assert.equal(entry.status, 'FAIL');
  assert.match(entry.detail, /no description: line/);
  assert.match(entry.detail, /agents\.js:1915/);
  assert.equal(result.status, 1);
});

// ------------------------------------------- third review round (C2, C4, C5, C6, C7)
//
// Each of these is the exact shape the third review produced: a value that Pi (or the
// installed package) rejects but the doctor used to accept, or a diagnostic that echoed
// something it must never print. The controls at the end of each test keep the case from
// passing for the wrong reason (a check that fires on everything proves nothing).

test('C2: providers entries must be non-empty strings, deduped after trim+lowercase', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'web-search.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = () => fs.writeFileSync(file, JSON.stringify(config, null, 2));
  const providers = () => {
    const result = run(['--json', '--agent-dir', dir]);
    return { result, entry: result.report.results.find((item) => item.label === 'web-search providers') };
  };

  // (a) 0.44.0 compares duplicates AFTER trim().toLowerCase(): "exa" and " ExA " are the same
  //     provider, and normalizeResolvedProviderList throws "must not contain duplicates".
  config.searchRouting.providers = ['exa', ' ExA '];
  write();
  const dup = providers();
  assert.equal(dup.entry.status, 'FAIL', '["exa", " ExA "] is a duplicate on 0.44.0');
  const installedVersion = JSON.parse(fs.readFileSync(path.join(AGENT, 'npm/node_modules/pi-web-access/package.json'), 'utf8')).version;
  assert.ok(dup.entry.detail.includes(`duplicates rejected by pi-web-access ${installedVersion} `));
  assert.match(dup.entry.detail, /trim\+lowercase/);
  assert.equal(dup.result.status, 1);

  // (b) A non-string entry must fail. `[["exa"]]` used to pass because
  //     String(["exa"]) === "exa"; on 0.44.0 a non-string is normalised to "" and then
  //     rejected as an invalid provider.
  config.searchRouting.providers = [['exa']];
  write();
  const nested = providers();
  assert.equal(nested.entry.status, 'FAIL', 'a nested array is not a provider name');
  assert.match(nested.entry.detail, /providers\[0\] is not a string \(object/);
  assert.equal(nested.result.status, 1);

  // (c) An empty / whitespace-only entry is the same invalid-provider failure.
  config.searchRouting.providers = ['exa', '   '];
  write();
  const blank = providers();
  assert.equal(blank.entry.status, 'FAIL');
  assert.match(blank.entry.detail, /providers\[1\] is an empty string/);

  // Control: the same names in legal spellings (one padded) still PASS, and the reported
  // order is the normalised one.
  config.searchRouting.providers = ['exa', ' anysearch '];
  write();
  const ok = providers();
  assert.equal(ok.entry.status, 'PASS');
  assert.match(ok.entry.detail, /exa -> anysearch/);
});

test('C4: a malformed provider URL is redacted in every diagnostic, never echoed', (t) => {
  const dir = fixture(t);
  // Built by concatenation: the value must never appear verbatim in this file either.
  const fake = 'synth' + 'omatic' + '-key-4711';
  const models = path.join(dir, 'models.json');
  const config = JSON.parse(fs.readFileSync(models, 'utf8'));
  const provider = config.providers.magpie;
  const write = () => fs.writeFileSync(models, JSON.stringify(config, null, 2));

  provider.apiKey = 'literal-key-not-a-reference';
  for (const baseUrl of [
    'http://someone:' + fake + '@',              // URL() throws: no host at all
    'someone:' + fake + '@127.0.0.1:1234/v1',    // URL() parses with an empty host and keeps the userinfo
  ]) {
    provider.baseUrl = baseUrl;
    write();
    const result = run(['--json', '--agent-dir', dir]);
    const entry = result.report.results.find((item) => item.label === 'credential references');
    assert.equal(entry.status, 'FAIL', 'a literal key on an unparsable host is still a leak');
    // The old code returned the raw baseUrl when new URL() failed, so the value landed in
    // --json. Neither the reference diagnostic nor the magpie provider line may echo it.
    assert.equal(result.stdout.includes(fake), false,
      'the value must not appear in --json for baseUrl shape ' + JSON.stringify(baseUrl));
    assert.equal(result.stderr.includes(fake), false, 'the value must not appear on stderr');
    assert.equal(entry.detail.includes(fake), false, 'the detail must not echo userinfo: ' + entry.detail);
    assert.match(entry.detail, /unparsable url \(ERR_INVALID_URL\)|no host/);
    assert.equal(result.status, 1);
  }

  // Control: a $VAR reference on the same malformed host is not a literal secret (and $HOME
  // is set, so the reference itself resolves).
  provider.apiKey = '$HOME';
  provider.baseUrl = 'someone:' + fake + '@127.0.0.1:1234/v1';
  write();
  const control = run(['--json', '--agent-dir', dir]);
  const controlEntry = control.report.results.find((item) => item.label === 'credential references');
  assert.equal(controlEntry.status, 'PASS');
  assert.equal(control.stdout.includes(fake), false, 'redaction does not depend on the key being literal');
});

test('C4: the magpie provider line never echoes a synthetic credential either', (t) => {
  // The review named this item: `providers.magpie.baseUrl` itself reached --json, not just the
  // credential diagnostic. Three shapes defeat every string-level strip: a space inside the
  // userinfo (`alice hunter2@/v1`, which no `[^\s]*@` matches), a query with no host at all
  // (`?token=...`, which has no authority for a query parser to find), and the triple-slash
  // form. The provider line prints a URL on both its PASS and its FAIL path, so both are asked.
  const dir = fixture(t);
  const fake = 'synth' + 'omatic' + '-key-4711';
  const models = path.join(dir, 'models.json');
  const config = JSON.parse(fs.readFileSync(models, 'utf8'));
  const provider = config.providers.magpie;
  provider.apiKey = '$HOME';
  const providerEntry = (result) => result.report.results.find((item) => item.label === 'magpie provider');

  for (const baseUrl of [
    'alice ' + fake + '@',
    'alice ' + fake + '@/v1',
    '?token=' + fake,
    'http:///v1?token=' + fake,
    '/v1?api_key=' + fake,
  ]) {
    provider.baseUrl = baseUrl;
    fs.writeFileSync(models, JSON.stringify(config, null, 2));
    const result = run(['--json', '--agent-dir', dir, '--modules', 'magpie']);
    const entry = providerEntry(result);
    assert.equal(entry.status, 'FAIL', 'a non-loopback baseUrl is a FAIL: ' + JSON.stringify(baseUrl));
    assert.match(entry.detail, /not a loopback http\(s\) URL/);
    assert.equal(result.stdout.includes(fake), false,
      'the magpie provider item must not echo the credential for ' + JSON.stringify(baseUrl));
    assert.equal(entry.detail.includes(fake), false, 'the detail must not echo it: ' + entry.detail);
    assert.equal(result.status, 1);
  }

  // The PASS path prints the URL too: userinfo and the whole query string are dropped, so a
  // loopback endpoint can be reported without anything that could be a credential.
  provider.baseUrl = 'http://alice:' + fake + '@127.0.0.1:3425/v1?token=' + fake;
  fs.writeFileSync(models, JSON.stringify(config, null, 2));
  const loopback = run(['--json', '--agent-dir', dir, '--modules', 'magpie']);
  const passed = providerEntry(loopback);
  assert.equal(passed.status, 'PASS', 'the endpoint is loopback, so it passes: ' + passed.detail);
  assert.equal(loopback.stdout.includes(fake), false, 'the PASS line must be redacted too');
  // The rule is stronger than "redact the secret-shaped value": nothing after `?` or `#` is
  // printed at all, so no future query shape can leak by not looking secret enough.
  assert.doesNotMatch(passed.detail, /[?#]/, 'a printed URL carries no query and no fragment');
  assert.match(passed.detail, /^http:\/\/127\.0\.0\.1:3425\/v1/);
  assert.equal(loopback.status, 0);
});

test('C5: a 3xx from the embedding unit fails and is not followed anywhere', async (t) => {
  // Two stubs: the doctor's endpoint (loopback) answers 307, and the redirect target is
  // 0.0.0.0 - not loopback for the doctor, but a host this machine really does reach, so a
  // followed redirect would show up as a second request. forwarded===0 is the proof.
  let forwarded = 0;
  const target = http.createServer((request, response) => {
    forwarded += 1;
    request.resume();
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ embedding: new Array(384).fill(0) }] }));
    });
  });
  await new Promise((resolve) => target.listen(0, '0.0.0.0', resolve));
  t.after(() => new Promise((resolve) => target.close(resolve)));

  let received = 0;
  const redirector = http.createServer((request, response) => {
    received += 1;
    request.resume();
    request.on('end', () => {
      response.writeHead(307, { location: 'http://0.0.0.0:' + target.address().port + '/v1/embeddings' });
      response.end();
    });
  });
  await new Promise((resolve) => redirector.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => redirector.close(resolve)));

  const url = 'http://127.0.0.1:' + redirector.address().port + '/v1/embeddings';
  const result = await runAsync(['--json', '--modules', 'memory'], { PI_DOCTOR_EMBEDDING_URL: url });
  const entry = result.report.results.find((item) => item.label === 'local embedding');
  assert.equal(entry.status, 'FAIL', 'a redirect is not a healthy endpoint');
  assert.match(entry.detail, /HTTP 307/);
  assert.match(entry.detail, /not followed/);
  assert.equal(received, 1, 'the doctor sends exactly one request');
  assert.equal(forwarded, 0, 'fetch() must not follow the redirect and re-POST the probe');
  assert.equal(result.status, 1);

  // Control: the same body answering 200 passes, so the FAIL above comes from the 3xx alone.
  const direct = http.createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ embedding: new Array(384).fill(0) }] }));
    });
  });
  await new Promise((resolve) => direct.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => direct.close(resolve)));
  const ok = await runAsync(['--json', '--modules', 'memory'],
    { PI_DOCTOR_EMBEDDING_URL: 'http://127.0.0.1:' + direct.address().port + '/v1/embeddings' });
  assert.equal(statusOf(ok.report, 'local embedding'), 'PASS');
});

test('C6: a declared range the installed version does not satisfy fails', (t) => {
  const dir = fixture(t);
  fakeVendor(dir, { installed: '0.49.12' });
  const manifest = path.join(dir, 'vendor/package.json');
  const declared = (range) => {
    fs.writeFileSync(manifest, JSON.stringify({ dependencies: { '@cortexkit/pi-magic-context': range } }));
    const result = run(['--json', '--agent-dir', dir]);
    return { result, entry: result.report.results.find((item) => item.label === 'vendor packages') };
  };

  // The review's case: the installed 0.49.12 against `>=9.0.0 <10.0.0` is false for npm's own
  // semver.satisfies, and the doctor used to answer PASS ("comparison not supported").
  const mismatch = declared('>=9.0.0 <10.0.0');
  assert.equal(mismatch.entry.status, 'FAIL', '0.49.12 does not satisfy >=9.0.0 <10.0.0');
  assert.match(mismatch.entry.detail, /does not satisfy declared >=9\.0\.0 <10\.0\.0/);
  assert.match(mismatch.entry.detail, /semver\.satisfies is false/);
  assert.equal(mismatch.result.status, 1);

  // Same class, ranges npm cannot parse at all: FAIL with the syntax message, never
  // "unverified" treated as fine.
  const bad = declared('not-a-valid-range');
  assert.equal(bad.entry.status, 'FAIL');
  assert.match(bad.entry.detail, /declared range "not-a-valid-range" is not a valid semver range/);
  assert.equal(bad.result.status, 1);

  for (const range of ['latest', '1.2.3.4', '>=x.y.z']) {
    const entry = declared(range).entry;
    assert.equal(entry.status, 'FAIL', JSON.stringify(range) + ' is not a semver range');
    assert.match(entry.detail, /not a valid semver range|is empty/);
  }

  // Control: the range in the lock file, and two range shapes 0.49.12 really is inside, still
  // PASS - the FAIL above comes from the version, not from the range being unusual.
  for (const range of ['^0.49.12', '>=0.49.0 <0.50.0', '0.49']) {
    const ok = declared(range);
    assert.equal(ok.entry.status, 'PASS', JSON.stringify(range) + ' contains 0.49.12');
    assert.match(ok.entry.detail, /pi-magic-context@0\.49\.12/);
    assert.match(ok.entry.detail, /declared range and lock file agree/);
    assert.doesNotMatch(ok.entry.detail, /comparison not supported/);
  }
});

test('C6: without the semver package an uncomparable range fails closed', (t) => {
  // loadSemver() resolves npm/node_modules/semver; without it the checker falls back to its
  // four supported forms. `>=9.0.0 <10.0.0` is not one of them, and "this checker cannot read
  // it" must be a FAIL (the operator has to see the mismatch), never a PASS.
  const dir = fixture(t);
  fakeVendor(dir, { installed: '0.49.12' });
  fs.unlinkSync(path.join(dir, 'npm'));
  fs.writeFileSync(path.join(dir, 'vendor', 'package.json'),
    JSON.stringify({ dependencies: { '@cortexkit/pi-magic-context': '>=9.0.0 <10.0.0' } }));

  const result = run(['--json', '--agent-dir', dir, '--modules', 'memory']);
  const entry = result.report.results.find((item) => item.label === 'vendor packages');
  assert.equal(entry.status, 'FAIL', 'an unreadable range must not be reported as fine');
  assert.match(entry.detail, /is not a valid semver range/);
  assert.equal(result.status, 1);
});

test('C7: the role verdict follows the loader for every description shape', (t) => {
  const dir = fixture(t);
  const file = path.join(dir, 'agents/review.md');
  const original = fs.readFileSync(file, 'utf8');
  const lines = original.split('\n');
  const descLine = lines.findIndex((line) => line.startsWith('description:'));
  assert.ok(descLine >= 0, 'the fixture role must have a description to replace');
  const roleWith = (replacement) => {
    fs.writeFileSync(file,
      [...lines.slice(0, descLine), ...replacement, ...lines.slice(descLine + 1)].join('\n'));
    const result = run(['--json', '--agent-dir', dir]);
    return { result, entry: result.report.results.find((item) => item.label === 'role files') };
  };

  // The loader (pi-subagents parseFrontmatter) resolves every one of these to "" and skips the
  // role, so the doctor must FAIL on them. `description: |` with an empty block was the review's
  // case: the old raw-line check saw the `|` and called it a description. `""` is two truthy
  // characters to that check and an empty string to the loader.
  for (const replacement of [
    ['description: |'],
    ['description: |-'],
    ['description: '],
    ['description: ""'],
    ["description: ''"],
    ['description: |', 'model: magpie/auto/deepseek-v4.1-flash'],
  ]) {
    const { result, entry } = roleWith(replacement);
    assert.equal(entry.status, 'FAIL', JSON.stringify(replacement) + ' is empty to the loader');
    assert.match(entry.detail, /reads as empty/);
    assert.match(entry.detail, /agents\.js:1915/);
    assert.equal(result.status, 1);
  }

  // The other direction the review found: `description:` plus an indented body IS a real
  // description to the loader, and the doctor used to report FAIL on it.
  for (const replacement of [
    ['description:', '  独立验收：核对声明与真实证据'],
    ['description: >', '  折行说明'],
    ['description: |', '  第一行', '  第二行'],
  ]) {
    const { entry } = roleWith(replacement);
    assert.equal(entry.status, 'PASS', JSON.stringify(replacement) + ' is a description to the loader');
  }

  // Spaces are truthy to the loader, so the role loads - but a description made of spaces
  // names nothing. WARN, the same line the loader's own truthiness test draws.
  const spaces = roleWith(['description: "   "']);
  assert.equal(spaces.entry.status, 'WARN');
  assert.match(spaces.entry.detail, /whitespace only/);

  // Control: the shipped description still passes.
  fs.writeFileSync(file, original);
  assert.equal(statusOf(run(['--json', '--agent-dir', dir]).report, 'role files'), 'PASS');
});

// ------------------------------------------- sixth review round (C4, C6, C7, protocol)
// The BLOCKERs of that round were shapes the previous round's strips did not cover: an OAuth
// fragment, a userinfo that one missing slash pushes into the path, a URL scheme nobody
// measured, a prerelease the hand-rolled comparator truncated, and a duplicate `name:` whose
// last line the loader keeps while the doctor read the first.

test('C4: an OAuth fragment and a one-slash userinfo path never echo the credential', (t) => {
  const dir = fixture(t);
  const fake = 'synth' + 'omatic' + '-key-4711';
  const models = path.join(dir, 'models.json');
  const config = JSON.parse(fs.readFileSync(models, 'utf8'));
  const provider = config.providers.magpie;
  provider.apiKey = '$HOME';
  const providerEntry = (result) => result.report.results.find((item) => item.label === 'magpie provider');
  const encoded = encodeURIComponent('//alice:' + fake + '@x');

  for (const [baseUrl, expectsPathPlaceholder] of [
    // An implicit-grant fragment: the URL parser keeps it out of `search`, so a query-only
    // redaction never saw it and the old line printed `#access_token=...` verbatim.
    ['http://127.0.0.1:3425/v1#access_token=' + fake, false],
    ['http://127.0.0.1:3425/v1#password=' + fake, false],
    // One slash short of an authority: `user:pw@host` becomes part of the PATH, where
    // `url.username = ''` and the `//...@` strip both do nothing.
    ['http:/127.0.0.1:3425/v1/alice:' + fake + '@x', false],
    ['http://127.0.0.1:3425/v1?next=/alice:' + fake + '@x', false],
    // The seventh review's shape: the same credential percent-encoded, so neither `:` nor `@`
    // appears literally anywhere. The old line printed `?next=%2F%2Falice%3Apw%40x` whole.
    ['http://127.0.0.1:3425/v1?next=' + encoded, false],
    ['http://127.0.0.1:3425/v1?next=' + encodeURIComponent(encoded), false],
    ['http://127.0.0.1:3425/v1/' + encoded, true],
  ]) {
    provider.baseUrl = baseUrl;
    fs.writeFileSync(models, JSON.stringify(config, null, 2));
    const result = run(['--json', '--agent-dir', dir, '--modules', 'magpie']);
    const entry = providerEntry(result);
    assert.equal(entry.status, 'PASS', 'the host is loopback, so the verdict stays PASS');
    assert.equal(result.stdout.includes(fake), false,
      'no diagnostic may echo the credential for ' + JSON.stringify(baseUrl) + ': ' + entry.detail);
    assert.equal(entry.detail.includes(fake), false, 'the detail must not echo it: ' + entry.detail);
    // The invariant that survives new shapes: a printed URL carries scheme, host, port and path
    // only. Only the path case needs a placeholder, because it is the one that cannot be dropped.
    assert.doesNotMatch(entry.detail, /[?#]/, 'nothing after ? or # is printed: ' + entry.detail);
    assert.match(entry.detail, /^http:\/\/127\.0\.0\.1:3425\//, 'host and port survive: ' + entry.detail);
    if (expectsPathPlaceholder) assert.match(entry.detail, /%3Credacted%3E/, entry.detail);
  }
});

test('C4: a malformed percent escape does not disarm the path redaction', (t) => {
  // The eighth review's shape: percent-encoded userinfo in the PATH plus one malformed escape
  // (`%ZZ`) somewhere else in the same path. `decodeURIComponent` throws on `%ZZ`,
  // `decodeRepeatedly` returned the input unchanged on that throw, so `hidesUserinfo` said "no
  // credential here" and the line printed `%2F%2Fsynthetic-user%3Asynthetic-pw%40remote.example`
  // while the check reported PASS.
  const dir = fixture(t);
  const user = 'synthetic-user';
  const fake = 'synthetic' + '-pw' + '-4f1e';
  const models = path.join(dir, 'models.json');
  const config = JSON.parse(fs.readFileSync(models, 'utf8'));
  config.providers.magpie.apiKey = '$HOME';
  const providerEntry = (result) => result.report.results.find((item) => item.label === 'magpie provider');
  const encoded = '%2F%2F' + user + '%3A' + fake + '%40remote.example';

  for (const path of [
    '/' + encoded + '/%ZZ/v1',
    '/' + encoded.replace(fake, fake + '%20with%20spaces'),
    '/' + encodeURIComponent(user + ': ' + fake + '\t tail@remote.example'),
    '/' + encodeURIComponent(user + ' :' + fake + '@remote.example').replace(/%/g, '%25'),
    '/' + encoded.replace(/%/g, '%252525'), // four encoding layers
    '/' + encodeURIComponent(user + ':' + fake + '%2Ftail@remote.example'),
    '/' + encoded + '/%G1',
    '/bad%ZZ/' + encoded,
    // Encoded twice and then broken: the strict decoder gives up on the `%ZZ` too.
    '/' + encoded.replace(/%/g, '%25') + '/%ZZ',
    // A valid multi-byte sequence next to the broken one (the lenient decoder works byte by byte).
    '/%E4%B8%AD%25ZZ/' + encoded,
  ]) {
    config.providers.magpie.baseUrl = 'http://127.0.0.1:3425' + path;
    fs.writeFileSync(models, JSON.stringify(config, null, 2));
    const result = run(['--json', '--agent-dir', dir, '--modules', 'magpie']);
    const entry = providerEntry(result);
    assert.equal(entry.status, 'PASS', 'loopback host, so the verdict stays PASS: ' + path);
    for (const needle of [user, fake]) {
      assert.equal(result.stdout.includes(needle), false,
        'no diagnostic may echo ' + needle + ' for ' + JSON.stringify(path) + ': ' + entry.detail);
    }
    // The invariant: a path that cannot be proven clean becomes the placeholder whole.
    assert.match(entry.detail, /%3Credacted%3E/, 'the path is replaced, not printed: ' + entry.detail);
    assert.doesNotMatch(entry.detail, /%2F%2F|%3A%2F/i, 'no encoded userinfo survives: ' + entry.detail);
  }

  // Control: a path with no credential shape is still printed, so the placeholder is not the
  // answer to everything.
  for (const pathname of ['/v1/%E4%B8%AD', '/中文%20档案/@team', '/space%20here/@team']) {
    config.providers.magpie.baseUrl = 'http://127.0.0.1:3425' + pathname;
    fs.writeFileSync(models, JSON.stringify(config, null, 2));
    const control = run(['--json', '--agent-dir', dir, '--modules', 'magpie']);
    const shown = providerEntry(control);
    assert.equal(shown.status, 'PASS');
    assert.equal(control.status, 0);
    assert.ok(shown.detail.startsWith(new URL(config.providers.magpie.baseUrl).href + ','), shown.detail);
  }
});

test('C9 protocol: a non-http magpie baseUrl fails instead of passing on its hostname', (t) => {
  // The review set providers.magpie.baseUrl to `ftp://127.0.0.1/v1`: loopback hostname, so the
  // old host-only test returned true and the doctor printed PASS for an endpoint that cannot
  // serve a POST, while the same line's redaction called the URL "not an absolute http(s) URL".
  const dir = fixture(t);
  const models = path.join(dir, 'models.json');
  const config = JSON.parse(fs.readFileSync(models, 'utf8'));
  config.providers.magpie.apiKey = '$HOME';

  for (const [baseUrl, scheme] of [['ftp://127.0.0.1/v1', 'ftp:'], ['file://127.0.0.1/v1', 'file:']]) {
    config.providers.magpie.baseUrl = baseUrl;
    fs.writeFileSync(models, JSON.stringify(config, null, 2));
    const result = run(['--json', '--agent-dir', dir, '--modules', 'magpie']);
    const entry = result.report.results.find((item) => item.label === 'magpie provider');
    assert.equal(entry.status, 'FAIL', baseUrl + ' is not an http endpoint');
    assert.match(entry.detail, /not a loopback http\(s\) URL \(scheme /);
    assert.ok(entry.detail.includes('scheme ' + scheme), 'the scheme must be named: ' + entry.detail);
    assert.equal(result.status, 1);
  }

  // Control: the same host over http still passes, so the FAIL is about the scheme.
  config.providers.magpie.baseUrl = 'http://127.0.0.1:3425/v1';
  fs.writeFileSync(models, JSON.stringify(config, null, 2));
  const ok = run(['--json', '--agent-dir', dir, '--modules', 'magpie']);
  assert.equal(ok.report.results.find((item) => item.label === 'magpie provider').status, 'PASS');
  assert.equal(ok.status, 0);
});

test('C6: without semver a prerelease never satisfies a non-prerelease range', (t) => {
  // The review installed 0.49.12-beta.1 and declared `^0.49.12` / `0.49.12-beta.99`. The
  // installed semver.satisfies says false for both; the fallback comparator dropped `-beta.1`
  // in parseVersion() and compared 0.49.12 to 0.49.12, so the doctor said PASS and exited 0.
  const dir = fixture(t);
  const name = '@cortexkit/pi-magic-context';
  const lockOf = (version) => JSON.stringify({
    lockfileVersion: 3, packages: { ['node_modules/' + name]: { version } },
  });
  const declared = (range) => {
    fs.writeFileSync(path.join(dir, 'vendor', 'package.json'), JSON.stringify({ dependencies: { [name]: range } }));
    const result = run(['--json', '--agent-dir', dir, '--modules', 'memory']);
    return { result, entry: result.report.results.find((item) => item.label === 'vendor packages') };
  };

  // 1) semver present: npm's own answer, so the two implementations agree on the control too.
  fakeVendor(dir, { installed: '0.49.12-beta.1', lock: lockOf('0.49.12-beta.1') });
  const withSemver = declared('^0.49.12');
  assert.equal(withSemver.entry.status, 'FAIL');
  assert.match(withSemver.entry.detail, /semver\.satisfies is false/);
  assert.equal(withSemver.result.status, 1);

  // 2) the review's condition: no semver package at all.
  fs.unlinkSync(path.join(dir, 'npm'));
  for (const range of ['^0.49.12', '0.49.12-beta.99', '>=0.49.12']) {
    const { result, entry } = declared(range);
    assert.equal(entry.status, 'FAIL', JSON.stringify(range) + ' must not contain 0.49.12-beta.1');
    assert.match(entry.detail, /prerelease/);
    assert.equal(result.status, 1);
  }

  // 3) controls: a range that names the same prerelease still passes, and so does a plain
  //    release version against the plain range - the FAIL above is the prerelease rule.
  const sameprerelease = declared('^0.49.12-beta.1');
  assert.equal(sameprerelease.entry.status, 'PASS', sameprerelease.entry.detail);
  fakeVendor(dir, { installed: '0.49.12', lock: lockOf('0.49.12') });
  const plain = declared('^0.49.12');
  assert.equal(plain.entry.status, 'PASS', plain.entry.detail);
  assert.equal(plain.result.status, 0);
});

test('C6: without semver the prerelease rules match semver.satisfies in both directions', (t) => {
  // The seventh review's three cases. The fallback compared the prerelease strings for equality
  // and ignored which x.y.z the comparator was on, so `0.49.12` passed an exact `0.49.12-rc.3`,
  // `0.49.13-rc.3` passed `~0.49.12-rc.3`, and `0.49.12-rc.4` failed `^0.49.12-rc.3` (the only
  // one of the three the installed semver calls a PASS).
  const dir = fixture(t);
  const name = '@cortexkit/pi-magic-context';
  const lockOf = (version) => JSON.stringify({
    lockfileVersion: 3, packages: { ['node_modules/' + name]: { version } },
  });
  const statusFor = (installed, range) => {
    fakeVendor(dir, { installed, lock: lockOf(installed) });
    fs.writeFileSync(path.join(dir, 'vendor', 'package.json'),
      JSON.stringify({ dependencies: { [name]: range } }));
    const result = run(['--json', '--agent-dir', dir, '--modules', 'memory']);
    return { status: statusOf(result.report, 'vendor packages'), exit: result.status };
  };

  const cases = [
    ['0.49.12', '0.49.12-rc.3', 'FAIL'],
    ['0.49.13-rc.3', '~0.49.12-rc.3', 'FAIL'],
    ['0.49.12-rc.4', '^0.49.12-rc.3', 'PASS'],
    ['0.49.12-rc.3', '^0.49.12-rc.3', 'PASS'],
    ['0.49.12', '^0.49.12-rc.3', 'PASS'],
    ['0.49.12-rc.2', '^0.49.12-rc.3', 'FAIL'],
  ];
  // With the installed semver first: it is the answer the fallback has to reproduce.
  const withSemver = cases.map(([installed, range]) => statusFor(installed, range));
  fs.unlinkSync(path.join(dir, 'npm'));
  cases.forEach(([installed, range, expected], index) => {
    const fallback = statusFor(installed, range);
    assert.equal(withSemver[index].status, expected,
      'semver.satisfies is the reference: ' + installed + ' vs ' + range);
    assert.equal(fallback.status, expected,
      'without semver: ' + installed + ' vs ' + range + ' (exit ' + fallback.exit + ')');
  });
});

test('C6: without semver the version grammar is npm\'s, leading zeros and build metadata included', (t) => {
  // The eighth review's two shapes. The fallback matched `x.y.z` plus a loose `[-+]…` tail, so:
  //   - `0.49.12-rc.01` (a numeric identifier with a leading zero, which semver.org §9 forbids)
  //     was read as `rc.1` and passed `^0.49.12-rc.1`, while `semver.satisfies` answers false;
  //   - `^0.49.12-rc.1+build` (build metadata is legal, §10) was rejected as an invalid range,
  //     while the installed semver accepts it.
  const dir = fixture(t);
  const name = '@cortexkit/pi-magic-context';
  const lockOf = (version) => JSON.stringify({
    lockfileVersion: 3, packages: { ['node_modules/' + name]: { version } },
  });
  const statusFor = (installed, range) => {
    fakeVendor(dir, { installed, lock: lockOf(installed) });
    fs.writeFileSync(path.join(dir, 'vendor', 'package.json'),
      JSON.stringify({ dependencies: { [name]: range } }));
    const result = run(['--json', '--agent-dir', dir, '--modules', 'memory']);
    const entry = result.report.results.find((item) => item.label === 'vendor packages');
    return { status: entry.status, detail: entry.detail, exit: result.status };
  };

  const cases = [
    // semver.valid() says null for the first two: a numeric prerelease identifier may not have a
    // leading zero, and a core number may not either.
    ['0.49.12-rc.01', '^0.49.12-rc.1', 'FAIL'],
    ['0.049.12', '^0.49.12', 'FAIL'],
    ['9007199254740992.0.0', '>=0.49.12', 'FAIL'],
    ['0.9007199254740992.0', '>=0.49.12', 'FAIL'],
    ['0.49.9007199254740992', '>=0.49.12', 'FAIL'],
    ['9007199254740991.0.0', '>=0.49.12', 'PASS'],
    ['0.49.12', '>=9007199254740992.0.0', 'FAIL'],
    ['9007199254740991.0.0', '^9007199254740991.0.0', 'FAIL'],
    ['0.49.12', '~0.9007199254740991.0', 'FAIL'],
    ['0.49.12', '^0.0.9007199254740991', 'FAIL'],
    ['9007199254740990.0.0', '^9007199254740990.0.0', 'PASS'],
    // A valid range with build metadata, and a prerelease that really is inside it.
    ['0.49.12-rc.1', '^0.49.12-rc.1+build', 'PASS'],
    ['0.49.12-rc.4', '^0.49.12-rc.1+build', 'PASS'],
    ['0.49.12-rc.0', '^0.49.12-rc.1+build', 'FAIL'],
    ...['', '>=', '^', '~'].flatMap((operator) => [
      ['1.2.3', operator + '1.2.3+' + 'v'.repeat(270), 'PASS'],
      ['1.2.2', operator + '1.2.3+' + 'v'.repeat(270), 'FAIL'],
      ['1.2.3', operator + '9007199254740992.0.0+' + 'v'.repeat(270), 'FAIL'],
      ['1.2.3+' + 'v'.repeat(270), operator + '1.2.3', 'FAIL'],
    ]),
  ];
  // The installed semver answers first; the fallback has to agree with it case by case.
  const withSemver = cases.map(([installed, range]) => statusFor(installed, range));
  fs.unlinkSync(path.join(dir, 'npm'));
  cases.forEach(([installed, range, expected], index) => {
    assert.equal(withSemver[index].status, expected,
      'semver is the reference for ' + installed + ' vs ' + range + ': ' + withSemver[index].detail);
    const fallback = statusFor(installed, range);
    assert.equal(fallback.status, expected,
      'without semver: ' + installed + ' vs ' + range + ' -> ' + fallback.detail);
    assert.equal(withSemver[index].exit, expected === 'PASS' ? 0 : 1, withSemver[index].detail);
    assert.equal(fallback.status, withSemver[index].status, 'semver/fallback must agree for every case');
    assert.equal(fallback.exit, withSemver[index].exit, 'semver/fallback exit must agree');
    assert.equal(fallback.exit, expected === 'PASS' ? 0 : 1, fallback.detail);
  });

  // The invalid-version FAIL names the reason, so a reader knows it is the grammar and not the
  // range: both branches use the same sentence.
  const invalid = statusFor('0.49.12-rc.01', '^0.49.12-rc.1');
  assert.match(invalid.detail, /is not a semver version/);
});

test('C7: the loader name decides, so a second empty name: fails', (t) => {
  // pi-subagents keeps the LAST duplicate frontmatter key. The review appended `name: ""` to a
  // valid role: the loader read name="" and skipped the role, the doctor read the first
  // `name:` with its own regex and printed PASS.
  const dir = fixture(t);
  const file = path.join(dir, 'agents/review.md');
  const original = fs.readFileSync(file, 'utf8');
  const lines = original.split('\n');
  const at = lines.findIndex((line) => line.startsWith('name:'));
  assert.ok(at >= 0, 'the fixture role must have a name: line');
  const withSecondName = (value) => {
    fs.writeFileSync(file, [...lines.slice(0, at + 1), value, ...lines.slice(at + 1)].join('\n'));
    const result = run(['--json', '--agent-dir', dir]);
    return { result, entry: result.report.results.find((item) => item.label === 'role files') };
  };

  for (const value of ['name: ""', 'name: ', "name: ''"]) {
    const { result, entry } = withSecondName(value);
    assert.equal(entry.status, 'FAIL', JSON.stringify(value) + ' is what the loader reads');
    assert.match(entry.detail, /no name: line the loader can read/);
    assert.match(entry.detail, /agents\.js:1915/);
    assert.equal(result.status, 1);
  }

  // A duplicate that renames the role is read the same way: the last one has to be the file name.
  const renamed = withSecondName('name: someone-else');
  assert.equal(renamed.entry.status, 'FAIL');
  assert.match(renamed.entry.detail, /does not match the file name review/);

  // Control: the role as shipped still passes.
  fs.writeFileSync(file, original);
  assert.equal(statusOf(run(['--json', '--agent-dir', dir]).report, 'role files'), 'PASS');
});
