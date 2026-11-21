// pi-doc-numbers tests. The script is what the docs and the CHANGELOG quote, so its two
// dangerous properties get a negative case each:
//   - a failure must never be printed as a success: a failing TAP summary and a run killed by a
//     signal both used to reach exit 0 (`--json` exited 0 unconditionally, and a partial TAP
//     stream has no `# fail` line to count, so the total stayed 0);
//   - a number must be parsed, not guessed: `60.5` was read as `60`, the per-model object form
//     produced no table at all, and a commented-out value could win over the live one.
//
// The fixtures live in scripts/fixtures/doc-numbers/. They are *.fixture.mjs, not *.test.mjs, so
// `node --test` discovery never picks them up: the interrupted one kills its runner on purpose.
//
// Inventory - 12 cases. `node --test scripts/pi-doc-numbers.test.mjs` re-runs all of them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { judge, tapOutcome } from './pi-doc-numbers.mjs';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(AGENT, 'scripts', 'pi-doc-numbers.mjs');
const FIXTURES = 'scripts/fixtures/doc-numbers';

const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], {
  cwd: AGENT,
  encoding: 'utf8',
  timeout: 300000,
  env: { ...process.env, ...env },
});

const jsonOf = (result) => JSON.parse(result.stdout);
const fixture = (name) => path.join(FIXTURES, name);

test('doctor table covers every mode and its counts add up', () => {
  const result = run(['--no-tests', '--json']);
  const data = jsonOf(result);
  for (const mode of ['default', 'core', 'memory', 'magpie']) {
    const row = data.doctor[mode];
    assert.ok(row, 'doctor mode ' + mode + ' missing from the report');
    assert.equal(row.error, undefined, 'doctor mode ' + mode + ' failed: ' + row.error);
    assert.equal(row.items, row.PASS + row.WARN + row.FAIL, mode + ': items must be PASS+WARN+FAIL');
  }
  // The default run is the union of the three module runs plus the shared platform check.
  const modules = data.doctor.core.items + data.doctor.memory.items + data.doctor.magpie.items;
  assert.equal(data.doctor.default.items, modules, 'default items must equal core+memory+magpie');
  assert.equal(result.status, data.doctor.default.FAIL > 0 ? 1 : 0);
});

test('a failing TAP summary exits non-zero, in text mode and in --json', () => {
  const env = { PI_DOC_NUMBERS_TEST_FILES: fixture('fail.fixture.mjs') };

  // The injection the review found: --json printed `fail: 1` and then exited 0.
  const json = run(['--json'], env);
  const data = jsonOf(json);
  assert.equal(data.totals.fail, 1, 'one case must be reported as failed');
  assert.equal(data.totals.pass, 1);
  assert.equal(data.verdict.failed, true, 'the verdict must carry the failure');
  assert.equal(data.exit, 1, 'the JSON body must state the exit code it used');
  assert.equal(json.status, 1, '--json must exit 1 when a test failed');

  const text = run([], env);
  assert.equal(text.status, 1, 'text mode must exit 1 when a test failed');
  assert.match(text.stdout, /== failures/);
  assert.match(text.stdout, /fail\.fixture\.mjs \(1 failed, exit 1\)/);
});

test('a passing run stays green, so the failure above comes from the fixture', () => {
  const env = { PI_DOC_NUMBERS_TEST_FILES: fixture('pass.fixture.mjs') };
  const json = run(['--json'], env);
  const data = jsonOf(json);
  assert.equal(data.totals.fail, 0);
  assert.equal(data.totals.tests, 2);
  assert.deepEqual(data.verdict.interrupted, []);
  assert.equal(json.status, 0, 'a clean fixture run must exit 0: ' + json.stdout);
});

test('a test run killed by a signal is reported as interrupted and exits non-zero', () => {
  // The old behaviour: the runner dies, TAP stops before `# tests`, no `# fail` line exists, so
  // the summed failures were 0 and the script exited 0 on a suite that never finished.
  const env = { PI_DOC_NUMBERS_TEST_FILES: fixture('interrupted.fixture.mjs') };

  const json = run(['--json'], env);
  const data = jsonOf(json);
  assert.equal(data.totals.fail, 0, 'a partial TAP stream has no failure count at all');
  assert.match(String(data.tests[0].interrupted), /killed by SIGKILL|no TAP summary/);
  assert.equal(data.verdict.interrupted.length, 1);
  assert.match(data.verdict.interrupted[0], /interrupted\.fixture\.mjs \(killed by SIGKILL\)/);
  assert.equal(data.verdict.failed, true);
  assert.equal(json.status, 1, 'an interrupted run must not exit 0');

  const text = run([], env);
  assert.equal(text.status, 1);
  assert.match(text.stdout, /== interrupted \(the run did not finish, counts are unknown, not zero\)/);
  assert.match(text.stdout, /interrupted\.fixture\.mjs \(killed by SIGKILL\)/);
});

test('a fractional ratio keeps its decimals', () => {
  const result = run(['--no-tests', '--json'], { PI_DOC_NUMBERS_CONFIG: fixture('ratio-fractional.jsonc') });
  const data = jsonOf(result);
  assert.equal(data.clamp.ratio.value, 60.5, '60.5 must not be truncated to 60');
  assert.equal(data.clamp.ratio.form, 'number');
  const row = data.clamp.rows.find((entry) => entry.window === 16000);
  assert.equal(row.ratioTokens, 9680, '16000 x 60.5% == 9680');
  // Text mode only needs a report to format: point it at the fast fixture, never at the real
  // suite (see the recursion guard in the script).
  assert.match(run([], { PI_DOC_NUMBERS_CONFIG: fixture('ratio-fractional.jsonc'), PI_DOC_NUMBERS_TEST_FILES: fixture('pass.fixture.mjs') }).stdout,
    /execute_threshold_percentage = 60\.5/);
});

test('a per-model object resolves through its default entry', () => {
  const result = run(['--no-tests', '--json'], { PI_DOC_NUMBERS_CONFIG: fixture('ratio-object.jsonc') });
  const data = jsonOf(result);
  assert.equal(data.clamp.ratio.value, 65);
  assert.match(data.clamp.ratio.form, /per-model object, `default` entry/);
  assert.match(data.clamp.ratio.form, /1 model override\(s\) ignored/);
  assert.equal(data.clamp.rows.find((entry) => entry.window === 128000).ratioTokens, 83200);
});

test('a commented-out value never wins over the live one', () => {
  const result = run(['--no-tests', '--json'], { PI_DOC_NUMBERS_CONFIG: fixture('ratio-comment.jsonc') });
  const data = jsonOf(result);
  assert.equal(data.clamp.ratio.value, 60, 'the comments mention 90 and 75; the body says 60');
  assert.equal(result.status, 0);
});

test('an unusable ratio is an error, not a guessed number', () => {
  const result = run(['--no-tests', '--json'], { PI_DOC_NUMBERS_CONFIG: fixture('ratio-object-no-default.jsonc') });
  const data = jsonOf(result);
  assert.equal(data.clamp.ratio.value, undefined, 'no number may be invented');
  assert.match(data.clamp.ratio.error, /per-model object with no numeric `default` entry/);
  assert.deepEqual(data.clamp.rows, [], 'no clamp table without a ratio');
  assert.equal(data.verdict.failed, true);
  assert.equal(result.status, 1, 'a config the script cannot read is a failure');
  assert.match(run([], { PI_DOC_NUMBERS_CONFIG: fixture('ratio-object-no-default.jsonc'), PI_DOC_NUMBERS_TEST_FILES: fixture('pass.fixture.mjs') }).stdout,
    /execute_threshold_percentage is a per-model object with no numeric `default` entry/);

  // A missing config file is the same class of failure: there is no clamp table and no usable
  // window ratio, so the report cannot be the numbers the docs quote. It used to be reported
  // and then silently skipped, exit 0.
  const missing = run(['--no-tests', '--json'], { PI_DOC_NUMBERS_CONFIG: '/nonexistent/mc.jsonc' });
  const missingData = jsonOf(missing);
  assert.equal(missingData.clamp.ratio.missing, true);
  assert.equal(missingData.verdict.clampFailures.length, 1, 'a missing config is a failure');
  assert.match(missingData.verdict.clampFailures[0], /config file not found/);
  assert.equal(missing.status, 1);
});

test('an empty test selection is a failure, not a green report about nothing', () => {
  // `PI_DOC_NUMBERS_TEST_FILES=, node scripts/pi-doc-numbers.mjs --json` printed
  // withTests:true, executed 0 cases and exited 0: a suite-shaped report with no suite.
  const result = run(['--json'], { PI_DOC_NUMBERS_TEST_FILES: ',' });
  const data = jsonOf(result);
  assert.equal(data.withTests, true);
  assert.deepEqual(data.tests, []);
  assert.equal(data.verdict.failed, true);
  assert.match(data.verdict.selectionFailures[0], /no test files selected/);
  assert.equal(result.status, 1, 'nothing measured must not exit 0');
  assert.match(result.stdout, /no test files selected/);
});

test('a TAP summary without # fail is incomplete, not a clean run', () => {
  // Injected by the review: `# tests 2` and `# pass 2` but no `# fail` line. The old reader
  // defaulted the missing count to 0 and summed it as zero failures.
  const truncated = tapOutcome('# tests 2\n# pass 2\n', 0, null);
  assert.equal(truncated.tests, 2);
  assert.equal(truncated.fail, undefined);
  assert.match(truncated.interrupted, /incomplete TAP summary \(missing # fail, exit 0\)/);

  // A complete summary stays clean, so the rule above is about the missing line.
  const complete = tapOutcome('# tests 2\n# pass 2\n# fail 0\n', 0, null);
  assert.equal(complete.interrupted, undefined);
  assert.equal(complete.fail, 0);

  // And a doctor that prints JSON with 0 FAIL yet exits non-zero is a failed run, not a PASS.
  const verdict = judge({
    doctor: { default: { items: 1, PASS: 1, WARN: 0, FAIL: 0, exit: 1 } },
    tests: [],
    withTests: false,
    clamp: { ratio: { value: 60 } },
    windows: [],
  });
  assert.equal(verdict.failed, true);
  assert.match(verdict.doctorFailures[0], /default \(exit 1 with 0 FAIL/);
});

test('the usable window and 60% numbers match the experiment doc', () => {
  // docs/mc-experiment-design.md quotes these: 786432 / 471859 and 868928 / 521357. They come
  // from models.json plus the installed window-geometry.ts, not from a round "1M window".
  const data = jsonOf(run(['--no-tests', '--json']));
  assert.equal(data.reserveCap.value, 0.25, 'OUTPUT_RESERVE_CAP_RATIO must be read from the bundle');
  const byModel = Object.fromEntries(data.windows.map((row) => [row.provider + '/' + row.model, row]));
  assert.equal(byModel['magpie/auto/deepseek-v4-pro'].usable, 786432);
  assert.equal(byModel['magpie/auto/deepseek-v4-pro'].ratioTokens, 471859);
  assert.equal(byModel['deepseek/deepseek-v4-pro'].usable, 868928);
  assert.equal(byModel['deepseek/deepseek-v4-pro'].ratioTokens, 521357);
});

test('static counts agree with the executed counts of real test files', () => {
  // --no-tests mode is what quick runs use for speed; it must not undercount against reality.
  // Two fast files, chosen so this test never launches its own file (that would recurse).
  const files = 'scripts/magic-context-overflow.test.mjs,scripts/magic-context-home.test.mjs';
  const staticRun = jsonOf(run(['--no-tests', '--json'], { PI_DOC_NUMBERS_TEST_FILES: files }));
  assert.equal(staticRun.tests.length, 2);
  for (const row of staticRun.tests) assert.ok(row.declared > 0, row.file + ' declares no test(');

  const executed = jsonOf(run(['--json'], { PI_DOC_NUMBERS_TEST_FILES: files }));
  for (const row of executed.tests) {
    const declared = staticRun.tests.find((entry) => entry.file === row.file).declared;
    assert.equal(row.declared, declared);
    assert.equal(row.interrupted, undefined, row.file + ' was interrupted: ' + row.interrupted);
    assert.equal(row.fail, 0, row.file + ' has failures');
    assert.ok(row.tests >= declared,
      row.file + ': ' + row.tests + ' executed cases but ' + declared + ' declared test( calls');
  }
  assert.equal(executed.totals.tests, executed.totals.pass + executed.totals.fail);
});
