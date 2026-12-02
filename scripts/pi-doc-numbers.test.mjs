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
// Inventory - `node --test scripts/pi-doc-numbers.test.mjs` prints the count. The number is not
// written here: a hand-maintained total is a number that rots the moment a case is added, and
// this repository has already paid for that twice (a CHANGELOG entry that said "12 cases" for a
// file that had 9, and a comment in docs-commands.test.mjs that claimed 8 cases while 9 existed).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoveredTestFiles, discoveryReport, judge, tapOutcome } from './pi-doc-numbers.mjs';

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

test('the usable window and trigger numbers match the experiment doc', () => {
  // docs/mc-experiment-design.md quotes the usable windows: 786432 and 868928. They come from
  // models.json plus the installed window-geometry.ts, not from a round "1M window".
  //
  // 2026-12-02 slimming: the deployment adopted the experiment's absolute threshold, so the
  // trigger is `execute_threshold_tokens.default` clamped to 90% of the window - 400000 for both
  // models here, not the 60% control-group pair (471859 / 521357), which the doc keeps as history.
  const data = jsonOf(run(['--no-tests', '--json']));
  assert.equal(data.reserveCap.value, 0.25, 'OUTPUT_RESERVE_CAP_RATIO must be read from the bundle');
  assert.equal(data.clamp.ratio.kind, 'tokens', 'the shipped config uses the absolute token threshold');
  assert.equal(data.clamp.ratio.value, 400000);
  const byModel = Object.fromEntries(data.windows.map((row) => [row.provider + '/' + row.model, row]));
  assert.equal(byModel['magpie/auto/deepseek-v4-pro'].usable, 786432);
  assert.equal(byModel['magpie/auto/deepseek-v4-pro'].ratioTokens, 400000);
  assert.equal(byModel['deepseek/deepseek-v4-pro'].usable, 868928);
  assert.equal(byModel['deepseek/deepseek-v4-pro'].ratioTokens, 400000);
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

test('a test-name filter that hides cases is a failure, not a 1/1 pass', () => {
  // The review ran the script with `NODE_OPTIONS=--test-name-pattern=…` matching nothing: Node
  // reports the FILE as one passing case, so a file with more cases printed `1/1`, the summed
  // totals looked clean and the script exited 0. The declaration count is the only thing that can
  // notice: it is read from the source, not from the run.
  const env = {
    PI_DOC_NUMBERS_TEST_FILES: fixture('pass.fixture.mjs'),
    NODE_OPTIONS: '--test-name-pattern=zzz-no-such-case-exists',
  };
  const json = run(['--json'], env);
  const data = jsonOf(json);
  assert.equal(data.tests[0].declared, 2, 'the fixture declares two test( calls');
  assert.equal(data.tests[0].tests, 1, 'the filter leaves only the file-level case');
  assert.equal(data.verdict.filteredFailures.length, 1);
  assert.match(data.verdict.filteredFailures[0], /declares 2 test\( case\(s\) but only 1 ran/);
  assert.match(data.verdict.filteredFailures[0], /test-name-pattern/);
  assert.equal(data.verdict.failed, true);
  assert.equal(json.status, 1, 'a run that silently skipped cases must not exit 0');
  assert.match(run([], env).stdout, /the totals above are not the suite/);

  // Control: the same fixture without the filter runs both cases and stays green.
  const clean = run(['--json'], { PI_DOC_NUMBERS_TEST_FILES: fixture('pass.fixture.mjs') });
  assert.equal(clean.status, 0, clean.stdout);
  assert.deepEqual(jsonOf(clean).verdict.filteredFailures, []);
});

test('a TAP summary whose parts do not add up is incomplete, not a clean run', () => {
  // The review's second C13 input: three complete-looking lines, one case reported out of nine.
  const lopsided = tapOutcome('# tests 9\n# pass 1\n# fail 0\n', 0, null);
  assert.equal(lopsided.tests, 9);
  assert.equal(lopsided.pass, 1);
  assert.match(lopsided.interrupted, /TAP summary does not add up \(tests=9, pass=1, fail=0/);
  assert.match(lopsided.interrupted, /8 case\(s\) never reported/);

  const verdict = judge({
    doctor: { default: { items: 1, PASS: 1, WARN: 0, FAIL: 0, exit: 0 } },
    tests: [{ file: 'scripts/x.test.mjs', declared: 9, ...lopsided }],
    withTests: true,
    clamp: { ratio: { value: 60 } },
    windows: [],
  });
  assert.equal(verdict.failed, true);
  assert.match(verdict.interrupted[0], /TAP summary does not add up/);

  // Skipped and todo cases are part of `# tests` but not of `# pass`; they must not look lost.
  const withSkips = tapOutcome('# tests 3\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 1\n', 0, null);
  assert.equal(withSkips.interrupted, undefined);
});

test('discovery covers every shape a bare node --test runs, and fails on an unlisted one', (t) => {
  // The old walker matched only `*.test.mjs`, skipped `tmp/`, and compared against
  // `git ls-files '*.test.mjs'` - so three shapes Node really runs were invisible to it. Each
  // path below was executed by a bare `node --test` on this machine (Node v24.21.0).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-numbers-discovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '// probe\n');
    return rel;
  };
  const expected = [
    write('tmp/probe.test.mjs'),        // discovered, and the old walker skipped tmp/
    write('scripts/test-probe.js'),     // discovered by the `test-*` glob, .js not .mjs
    write('scripts/test/plain.cjs'),    // discovered by the `test/**` glob
    write('scripts/nested/deep-test.mjs'), // discovered by the `*-test` glob
  ].sort();
  for (const ignored of [
    'scripts/fixtures/pass.fixture.mjs', // no default pattern matches `.fixture.mjs`
    '.hidden/hidden.test.mjs',           // dot-directories are skipped
    'node_modules/pkg/nm.test.mjs',      // node_modules is skipped
    'backups/old/archived.test.mjs.bak', // renamed out of the pattern
  ]) write(ignored);

  assert.deepEqual(discoveredTestFiles(root), expected,
    'the walker must name exactly the files a bare `node --test` would run');

  // And an unlisted discovered file is a failure: the totals would be about another suite.
  const verdict = judge({
    doctor: { default: { items: 1, PASS: 1, WARN: 0, FAIL: 0, exit: 0 } },
    tests: [{ file: 'scripts/pi-doctor.test.mjs', declared: 1, tests: 1, pass: 1, fail: 0, exit: 0 }],
    withTests: true,
    clamp: { ratio: { value: 60 } },
    windows: [],
    discovery: { checked: true, listed: 8, extra: ['tmp/probe.test.mjs'], missing: [] },
  });
  assert.equal(verdict.failed, true);
  assert.match(verdict.discoveryFailures[0], /tmp\/probe\.test\.mjs/);
  assert.match(verdict.discoveryFailures[0], /DEFAULT_TEST_FILES/);

  // A listed file the default patterns cannot see is the other direction of the same drift.
  const missing = judge({
    doctor: { default: { items: 1, PASS: 1, WARN: 0, FAIL: 0, exit: 0 } },
    tests: [],
    withTests: false,
    clamp: { ratio: { value: 60 } },
    windows: [],
    discovery: { checked: true, listed: 8, extra: [], missing: ['scripts/x.fixture.mjs'] },
  });
  assert.equal(missing.failed, true);
  assert.match(missing.discoveryFailures[0], /would not discover/);
});

test('discovery oracle names exactly the files a real `node --test` enumerates', (t) => {
  // The oracle, not another copy of the same regular expression: Node is asked which files it
  // discovers, and the walker has to answer the same list. The eighth review's gap was invisible
  // to the hand-written list above because both the walker and the test agreed on the same wrong
  // extension set: on Node v24.21.0 (`process.features.typescript` = `strip`) the default globs
  // also cover `.ts/.mts/.cts`, and `test-*` is a glob, so `test-.mjs` counts too. Measured on a
  // probe directory earlier: the old walker named 16 of 33 files, the fix names 33 of 33.
  //
  // Enumeration trick: with a name pattern that matches nothing, Node reports each discovered FILE
  // as its own top-level entry, so the `ok`/`not ok` lines are the file list.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-numbers-oracle-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel) => {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '// discovery probe\n');
    return rel;
  };

  const expected = [];
  for (const ext of ['js', 'cjs', 'mjs', 'ts', 'mts', 'cts']) {
    for (const stem of ['a.test', 'a-test', 'a_test', 'test-a', 'test']) expected.push(write(stem + '.' + ext));
  }
  expected.push(write('test-.mjs'));       // `test-*` with an empty tail: the old regex missed it
  expected.push(write('test-.cjs'));
  expected.push(write('test-a.b.mjs'));    // a dot in the tail is fine, it is still `test-*`
  expected.push(write('nested/test/deep/x.cjs'));
  expected.push(write('nested/test/deep/x.ts'));
  for (const ignored of [
    'a.test.mjs.bak',    // renamed out of every pattern (the archived operator tests)
    'a.test.d.mts',      // the extension must follow `.test` directly
    'plain.js',          // no pattern, no extension match
    'plain.ts',
    'a.test.jsx',        // jsx/tsx are NOT discovered, with or without type stripping
    'a.test.tsx',
    'notatest/y.js',     // only a directory named exactly `test` triggers the `test/**` rule
    'TEST.mjs',          // case sensitive
    '.hidden/a.test.mjs',
    'node_modules/pkg/a.test.mjs',
    'a.test.d.mts.bak',
  ]) write(ignored);

  // Discovery probes may produce exit 7 on the installed Node build (recorded in the
  // review log); only the complete stdout file set is evidence of discovery. The acceptance
  // runner separately rejects every zero-case run. Resource failures must still be explicit.
  const DISCOVERY_PROBE_EXIT_CODES = new Set([0, 7]);
  for (const flags of [[], ['--no-experimental-strip-types']]) {
    const env = { ...process.env, NODE_TEST_CONTEXT: undefined,
      NODE_OPTIONS: '"--test-name-pattern=zzz-no-match-in-this-directory"' };
    const native = spawnSync(process.execPath, [...flags, '--test', '--test-concurrency=1', '--test-reporter=tap'], {
      // This is a child discovery run inside the numeric-report test suite; bound its process
      // fanout and allow the same timeout as runNode so nested validation stays finite.
      cwd: root, encoding: 'utf8', timeout: 300000, env,
    });
    assert.ok(DISCOVERY_PROBE_EXIT_CODES.has(native.status), native.stdout + native.stderr);
    assert.doesNotMatch(native.stderr, /pthread_create|Resource temporarily unavailable/, native.stderr);
    const discovered = [...new Set((String(native.stdout).match(/^(?:not )?ok \d+ - (.+)$/gm) || [])
      .map((line) => line.replace(/^(?:not )?ok \d+ - /, '')))].sort();
    const walker = spawnSync(process.execPath, [...flags, '--input-type=module', '-e',
      'import {discoveredTestFiles} from ' + JSON.stringify(new URL('./pi-doc-numbers.mjs', import.meta.url).href)
      + '; console.log(JSON.stringify(discoveredTestFiles(' + JSON.stringify(root) + ')))'], {
      encoding: 'utf8', timeout: 30000, env,
    });
    assert.equal(walker.status, 0, walker.stderr);
    const selected = expected.filter((file) => flags.length === 0 || !/\.(?:ts|mts|cts)$/.test(file)).sort();
    assert.deepEqual(JSON.parse(walker.stdout), selected, 'walker flags: ' + flags);
    assert.deepEqual(discovered, selected, 'real Node flags: ' + flags);
  }

});

test('the shipped list is exactly what bare node --test discovers', () => {
  // The claim the docs make, checked against the real repository: no file inside Node's patterns
  // is missing from the list, and no listed file is outside them. A new test file must be added
  // to DEFAULT_TEST_FILES or renamed out of the pattern, or this fails.
  const report = discoveryReport();
  assert.equal(report.checked, true);
  assert.deepEqual(report.extra, [], 'these files bare `node --test` runs are not in the list');
  assert.deepEqual(report.missing, [], 'these listed files bare `node --test` would not discover');
  assert.equal(report.discovered, report.listed);
  assert.ok(report.listed >= 8);
});
