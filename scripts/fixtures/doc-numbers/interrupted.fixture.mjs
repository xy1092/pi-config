// Fixture for scripts/pi-doc-numbers.test.mjs: a test run that never finishes.
//
// The case kills its runner (`process.ppid` is the `node --test` parent of this file), so the
// TAP stream stops before the `# tests` summary and `scripts/pi-doc-numbers.mjs` sees a run
// killed by SIGKILL. That is the shape the old script summed as "0 failures, exit 0": no
// `# fail` line exists, so nothing was counted at all.
//
// Do not run this file by hand unless you mean to kill the test runner that spawned it -
// `node scripts/pi-doc-numbers.mjs` with PI_DOC_NUMBERS_TEST_FILES pointing here is the
// supported use (see the test file).
import test from 'node:test';

test('fixture: interrupts its own runner', () => {
  process.kill(process.ppid, 'SIGKILL');
});
