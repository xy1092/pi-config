import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const bundle = readFileSync(new URL('../vendor/node_modules/@cortexkit/pi-magic-context/dist/index.js', import.meta.url), 'utf8');
const start = bundle.indexOf('function registerPiDreamerProject(opts) {');
const end = bundle.indexOf('  const existing = registeredProjects2.get', start);
assert.ok(start >= 0 && end > start, 'Upstream registration function changed');
const prefix = bundle.slice(start, end);
// Execute the actual shipped admission guard without starting timers or model calls.
const admits = new Function('opts', 'resolve2', 'parse', 'homedir2', 'isUsableProjectIdentity',
  `${prefix}\n return true;\n}\nreturn registerPiDreamerProject(opts) === true;`);
const check = (projectDir, allowHomeProject, projectIdentity = 'git:test') =>
  admits({ projectDir, allowHomeProject, projectIdentity }, path.resolve, path.parse, homedir,
    value => typeof value === 'string' && value.length > 0);

test('home requires explicit opt-in; default and false stay blocked', () => {
  assert.equal(check(homedir(), undefined), false);
  assert.equal(check(homedir(), false), false);
  assert.equal(check(homedir(), true), true);
});
test('root and absent identity stay blocked even with opt-in', () => {
  assert.equal(check('/', true), false);
  assert.equal(check(homedir(), true, ''), false);
});
test('ordinary project directories remain admitted', () => {
  assert.equal(check(path.join(homedir(), 'projects/example'), false), true);
});
test('effective configuration is passed to the guard', () => {
  assert.ok(bundle.includes('allowHomeProject: current.config.allow_home_project === true,'));
});
