// Fixture for scripts/pi-doc-numbers.test.mjs: one passing and one failing case.
// The failing case is the injection point for "a failing TAP summary must not exit 0".
import test from 'node:test';

test('fixture: passing case', () => {});
test('fixture: deliberately failing case', () => {
  throw new Error('this failure is the point of the fixture');
});
