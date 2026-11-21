import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATES = path.join(AGENT, 'scripts/pi-upgrade-gates.py');
const PIN = JSON.stringify({ packages: ['npm:pi-knowledge@0.12.0'] });
const schema = /const SCHEMA_SQL = `([\s\S]*?)`;/.exec(fs.readFileSync(path.join(AGENT,
  'npm/node_modules/pi-knowledge/dist/src/storage/sqlite.js'), 'utf8'))[1];
const write = (file, content, mode = 0o600) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
};
function run(command, args, env, cwd = AGENT) {
  return spawnSync('timeout', ['60', command, ...args], { encoding: 'utf8', env, cwd, timeout: 65000 });
}
function fixture(t) {
  const parent = path.join(os.homedir(), 'tmp'); fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, 'upgrade-gates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'), repo = path.join(root, 'restic');
  const settings = path.join(home, '.pi/agent/settings.json'), kb = path.join(home, '.pi/knowledge');
  write(settings, PIN); write(path.join(home, '.pi/agent/AGENTS.md'), 'agents');
  write(path.join(home, '.config/cortexkit/magic-context.jsonc'), '{}');
  fs.mkdirSync(path.join(home, '.pi/agent/magic-context-storage'));
  fs.mkdirSync(kb, { recursive: true });
  const env = { ...process.env, HOME: home, TMPDIR: parent, RESTIC_PASSWORD: 'isolated-fixture',
    RESTIC_CACHE_DIR: path.join(root, 'cache'), PYTHONOPTIMIZE: '1' };
  const gate = (...args) => run('python3', [GATES, ...args], env);
  const restic = (...args) => run('restic', ['-r', repo, ...args], env);
  assert.equal(restic('init').status, 0, 'each isolated Restic fixture must init first');
  return { root, home, repo, env, settings, kb, gate, restic };
}
function database(f, populated = true) {
  const program = ['import sqlite3,sys', 'con=sqlite3.connect(sys.argv[1])',
    'con.executescript(' + JSON.stringify(schema) + ')', 'con.execute("insert into schema_version values(5)")'];
  if (populated) for (const id of ['first', 'second']) {
    program.push('con.execute("insert into knowledge_bases(id,name,created_at,updated_at,chunk_count,embedding_dimension) values(?,?,0,0,1,2)", (' + JSON.stringify(id) + ',' + JSON.stringify(id) + '))',
      'con.execute("insert into chunks(id,kb_id,content_hash,content,content_tokenized,file_path,indexed_at) values(?,?,?,\'word\',\'word\',\'f\',0)", (' + [id, id, id].map(JSON.stringify).join(',') + '))');
    const vector = Buffer.alloc(16); vector.writeUInt32LE(1); vector.writeUInt32LE(2, 4);
    write(path.join(f.kb, 'vectors', id + '.bin'), vector);
  }
  program.push('con.commit();con.close()');
  const result = run('python3', ['-c', program.join('\n'), path.join(f.kb, 'knowledge.db')], f.env);
  assert.equal(result.status, 0, result.stderr);
}
function backup(f, profile) {
  return f.gate('backup', '--repo', f.repo, '--profile', profile);
}
function snapshot(f, id, profile) {
  const target = fs.mkdtempSync(path.join(f.root, 'restore-'));
  return { target, result: f.gate('snapshot', '--repo', f.repo, '--profile', profile, '--id', id, '--target', target) };
}
function beforeBackup(f, program) {
  const located = run('bash', ['-c', 'command -v restic'], f.env).stdout.trim();
  const bin = path.join(f.root, 'bin'); fs.mkdirSync(bin);
  const python = '#!/usr/bin/env python3\nimport os,sys,pathlib\nif "backup" in sys.argv:\n'
    + program.split('\n').map(line => ' '+line).join('\n')
    + '\nos.execv(' + JSON.stringify(located) + ', [' + JSON.stringify(located) + ', *sys.argv[1:]])\n';
  write(path.join(bin, 'restic'), python, 0o700);
  f.env.PATH = bin + ':' + f.env.PATH;
}

test('knowledge backup verifies database, both vector files, pin and restored bytes', (t) => {
  const f = fixture(t); database(f);
  const result = backup(f, 'knowledge'); assert.equal(result.status, 0, result.stderr);
  const restored = snapshot(f, result.stdout.trim(), 'knowledge');
  assert.equal(restored.result.status, 0, restored.result.stderr);
  for (const name of ['knowledge.db', 'vectors/first.bin', 'vectors/second.bin']) {
    assert.deepEqual(fs.readFileSync(path.join(restored.target, f.kb, name)), fs.readFileSync(path.join(f.kb, name)));
  }
  fs.writeFileSync(f.settings, JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }));
  const bad = backup(f, 'knowledge'); assert.notEqual(bad.status, 0); assert.equal(bad.stdout, '');
});

test('backup refuses post-preflight missing DB, truncated vector and settings replaced by a link', (t) => {
  for (const mutation of ['database', 'vector', 'settings']) {
    const f = fixture(t); database(f);
    const target = mutation === 'database' ? path.join(f.kb, 'knowledge.db')
      : mutation === 'vector' ? path.join(f.kb, 'vectors/second.bin') : f.settings;
    beforeBackup(f, mutation === 'vector'
      ? 'pathlib.Path(' + JSON.stringify(target) + ').write_bytes(b"short")'
      : 'pathlib.Path(' + JSON.stringify(target) + ').unlink()'
        + (mutation === 'settings' ? '\npathlib.Path(' + JSON.stringify(target) + ').symlink_to(' + JSON.stringify(path.join(f.root, 'outside')) + ')' : ''));
    write(path.join(f.root, 'outside'), PIN);
    const result = backup(f, 'knowledge');
    assert.notEqual(result.status, 0, mutation + ': ' + result.stderr); assert.equal(result.stdout, '');
  }
});

test('general backup refuses a required config deleted after preflight', (t) => {
  const f = fixture(t);
  beforeBackup(f, 'pathlib.Path(' + JSON.stringify(path.join(f.home, '.config/cortexkit/magic-context.jsonc')) + ').unlink()');
  const result = backup(f, 'general'); assert.notEqual(result.status, 0); assert.equal(result.stdout, '');
});

test('snapshot rejects wrong host, tag, exact paths and missing required members', (t) => {
  const f = fixture(t); database(f);
  const paths = [f.kb, f.settings];
  const raw = (...args) => {
    const r = f.restic('backup', ...args, '--json'); assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim().split('\n').map(JSON.parse).find(row => row.message_type === 'summary').snapshot_id;
  };
  for (const args of [
    [...paths, '--tag', 'pre-knowledge-upgrade', '--host', 'other-machine'],
    [...paths, '--tag', 'wrong'], [f.kb, '--tag', 'pre-knowledge-upgrade'],
  ]) assert.notEqual(snapshot(f, raw(...args), 'knowledge').result.status, 0);
  fs.unlinkSync(path.join(f.kb, 'vectors/second.bin'));
  assert.notEqual(snapshot(f, raw(...paths, '--tag', 'pre-knowledge-upgrade'), 'knowledge').result.status, 0);
  fs.unlinkSync(path.join(f.kb, 'knowledge.db'));
  assert.notEqual(snapshot(f, raw(...paths, '--tag', 'pre-knowledge-upgrade'), 'knowledge').result.status, 0);
});

test('post-backup SHA256 comparison catches structurally valid vector content changes', (t) => {
  const f = fixture(t); database(f);
  beforeBackup(f, 'p=pathlib.Path(' + JSON.stringify(path.join(f.kb, 'vectors/second.bin')) + ')\nb=bytearray(p.read_bytes()); b[-1]=1; p.write_bytes(b)');
  const result = backup(f, 'knowledge'); assert.notEqual(result.status, 0);
  assert.equal(result.stdout, ''); assert.match(result.stderr, /SHA256/);
});

test('restore-config rejects directory and symlink targets and retains existing 0600 permissions', (t) => {
  const f = fixture(t), source = path.join(f.root, 'source'); write(source, PIN, 0o644);
  const target = path.join(f.root, 'target');
  fs.mkdirSync(target);
  const restore = () => f.gate('restore-config', '--source', source, '--target', target);
  assert.notEqual(restore().status, 0); assert.deepEqual(fs.readdirSync(target), []);
  fs.rmdirSync(target); fs.symlinkSync(source, target); assert.notEqual(restore().status, 0);
  assert.equal(fs.lstatSync(target).isSymbolicLink(), true);
  fs.unlinkSync(target); write(target, 'old', 0o600);
  assert.equal(restore().status, 0); assert.equal(fs.statSync(target).mode & 0o777, 0o600);
  fs.unlinkSync(source); fs.symlinkSync(target, source); assert.notEqual(restore().status, 0);
});

test('linked snapshot captures target and SHA256 while preserving target mode 0600', (t) => {
  const f = fixture(t); database(f);
  const outside = path.join(f.root, 'outside'); write(outside, PIN); fs.unlinkSync(f.settings); fs.symlinkSync(outside, f.settings);
  const result = backup(f, 'knowledge'); assert.equal(result.status, 0, result.stderr);
  fs.unlinkSync(outside);
  const restored = snapshot(f, result.stdout.trim(), 'knowledge');
  assert.equal(restored.result.status, 0, restored.result.stderr);
  const capture = fs.readdirSync(path.join(restored.target, f.home, 'tmp')).find(n => n.startsWith('knowledge-settings.'));
  const source = path.join(restored.target, f.home, 'tmp', capture, 'settings.json');
  assert.equal(fs.statSync(source).mode & 0o777, 0o600);
  const target = path.join(f.root, 'restored-settings.json'); write(target, 'old', 0o644);
  const restoredConfig = f.gate('restore-config', '--source', source, '--target', target, '--boundary', restored.target);
  assert.equal(restoredConfig.status, 0, restoredConfig.stderr);
  assert.equal(fs.statSync(target).mode & 0o777, 0o600); assert.equal(fs.readFileSync(target, 'utf8'), PIN);
  const record = JSON.parse(fs.readFileSync(path.join(path.dirname(source), 'manifest.json'), 'utf8'));
  assert.equal(record.link_target, outside); assert.match(record.sha256, /^[a-f0-9]{64}$/);
  fs.writeFileSync(source, PIN + ' ');
  assert.notEqual(f.gate('captured', path.dirname(source)).status, 0, 'valid pin with wrong SHA256 must fail');
});

test('git-rollback confines restore and revert to the specified repository and aborts missing cd', (t) => {
  const f = fixture(t), repo = path.join(f.root, 'git'); fs.mkdirSync(repo);
  const git = (...args) => { const r = run('git', args, f.env, repo); assert.equal(r.status, 0, r.stderr); return r; };
  git('init', '-q'); git('config', 'user.name', 'fixture'); git('config', 'user.email', 'fixture@example.invalid');
  write(path.join(repo, 'file'), 'first'); git('add', 'file'); git('commit', '-qm', 'first');
  write(path.join(repo, 'file'), 'dirty');
  const rollback = (directory, action) => run('python3', [GATES, 'git-rollback', '--repo', directory,
    '--action', action, '--selected', action === 'restore' ? 'file' : 'HEAD'], f.env, repo);
  const originalHead = git('rev-parse', 'HEAD').stdout;
  for (const action of ['restore', 'revert']) {
    assert.notEqual(rollback(path.join(repo, 'missing'), action).status, 0);
    assert.equal(git('rev-parse', 'HEAD').stdout, originalHead);
    assert.equal(fs.readFileSync(path.join(repo, 'file'), 'utf8'), 'dirty');
  }
  fs.mkdirSync(path.join(repo, 'sub')); assert.notEqual(rollback(path.join(repo, 'sub'), 'restore').status, 0);
  f.env.GIT_DIR = path.join(f.root, 'missing-git'); f.env.GIT_WORK_TREE = f.root;
  assert.equal(rollback(repo, 'restore').status, 0); assert.equal(fs.readFileSync(path.join(repo, 'file'), 'utf8'), 'first');
  delete f.env.GIT_DIR; delete f.env.GIT_WORK_TREE;
  write(path.join(repo, 'file'), 'second'); git('add', 'file'); git('commit', '-qm', 'second');
  const reverted = rollback(repo, 'revert'); assert.equal(reverted.status, 0, reverted.stderr);
  assert.equal(fs.readFileSync(path.join(repo, 'file'), 'utf8'), 'first');
});

test('archive-check is idempotent with already renamed files and rejects ambiguous directories', (t) => {
  const f = fixture(t), dir = path.join(f.root, 'archive'); fs.mkdirSync(dir);
  write(path.join(dir, 'one.test.mjs'), 'one'); write(path.join(dir, 'two.test.mjs.bak'), 'two');
  const check = () => f.gate('archive-check', dir, 'one.test.mjs', 'two.test.mjs');
  assert.equal(check().status, 0); assert.equal(check().status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'one.test.mjs.bak'), 'utf8'), 'one');
  write(path.join(dir, 'one.test.mjs'), 'conflict'); assert.notEqual(check().status, 0);
  fs.unlinkSync(path.join(dir, 'one.test.mjs')); fs.unlinkSync(path.join(dir, 'one.test.mjs.bak'));
  fs.mkdirSync(path.join(dir, 'one.test.mjs.bak')); assert.notEqual(check().status, 0);
  assert.notEqual(f.gate('archive-check', dir, '../escape').status, 0);
  fs.rmdirSync(path.join(dir, 'one.test.mjs.bak'));
  fs.symlinkSync(path.join(dir, 'missing'), path.join(dir, 'one.test.mjs.bak'));
  write(path.join(dir, 'one.test.mjs'), 'keep'); assert.notEqual(check().status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'one.test.mjs'), 'utf8'), 'keep');
  assert.equal(fs.lstatSync(path.join(dir, 'one.test.mjs.bak')).isSymbolicLink(), true);
});

test('restore-knowledge rejects a directory or symlink config before touching live data', (t) => {
  const f = fixture(t); database(f); const result = backup(f, 'knowledge'); assert.equal(result.status, 0, result.stderr);
  const original = fs.readFileSync(path.join(f.kb, 'knowledge.db'));
  for (const shape of ['directory', 'link']) {
    fs.rmSync(f.settings, { recursive: true });
    if (shape === 'directory') fs.mkdirSync(f.settings); else fs.symlinkSync(path.join(f.root, 'missing'), f.settings);
    const r = f.gate('restore-knowledge', '--repo', f.repo, '--id', result.stdout.trim());
    assert.notEqual(r.status, 0); assert.deepEqual(fs.readFileSync(path.join(f.kb, 'knowledge.db')), original);
    assert.equal(fs.readdirSync(path.dirname(f.kb)).some(n => n.includes('pre-restore')), false);
  }
  fs.unlinkSync(f.settings); write(f.settings, JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }));
  const r = f.gate('restore-knowledge', '--repo', f.repo, '--id', result.stdout.trim());
  assert.equal(r.status, 0, r.stderr); assert.equal(fs.readFileSync(f.settings, 'utf8'), PIN);
});

test('knowledge transaction restores the old database after swap or config staging failures', (t) => {
  const f = fixture(t); database(f); const saved = backup(f, 'knowledge'); assert.equal(saved.status, 0, saved.stderr);
  const liveDb = path.join(f.kb, 'knowledge.db'); write(liveDb, 'live-before-rollback');
  write(f.settings, JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }));
  for (const failure of ['swap', 'backup', 'stage', 'replace']) {
    const program = ['import runpy,sys,os,shutil', 'g=runpy.run_path(' + JSON.stringify(GATES) + ')',
      'def fail(*args,**kwargs): raise OSError("injected failure")'];
    if (failure === 'swap') program.push('original=os.rename',
      'def rename(src,dst):',
      ' if str(dst)==' + JSON.stringify(f.kb) + ' and ".pre-restore." not in str(src): fail()',
      ' return original(src,dst)', 'os.rename=rename');
    if (failure === 'backup') program.push('shutil.copy2=fail');
    if (failure === 'stage') program.push('os.fsync=fail');
    if (failure === 'replace') program.push('os.replace=fail');
    program.push('sys.argv=[' + JSON.stringify(GATES) + ',"restore-knowledge","--repo",' + JSON.stringify(f.repo)
      + ',"--id",' + JSON.stringify(saved.stdout.trim()) + ']', 'g["main"]()');
    const r = run('python3', ['-c', program.join('\n')], f.env); assert.notEqual(r.status, 0, failure);
    assert.equal(fs.readFileSync(liveDb, 'utf8'), 'live-before-rollback', failure);
    assert.match(fs.readFileSync(f.settings, 'utf8'), /0\.15\.0/);
    assert.equal(fs.readdirSync(path.dirname(f.settings)).some(n => n.includes('.new.')), false);
    assert.equal(fs.readdirSync(path.dirname(f.kb)).some(n => n.includes('knowledge.pre-restore.')), false);
  }
});

test('knowledge validation rejects malformed databases, schema, FTS and vector headers', (t) => {
  const f = fixture(t); database(f);
  const db = path.join(f.kb, 'knowledge.db'), original = fs.readFileSync(db);
  for (const sql of ['pragma user_version=1; drop table symbols;', 'update schema_version set version=6;',
    'drop trigger chunks_ai;', 'drop trigger chunks_ai; create trigger chunks_ai after insert on chunks begin select 1; end;']) {
    fs.writeFileSync(db, original);
    const changed = run('python3', ['-c', 'import sqlite3,sys; con=sqlite3.connect(sys.argv[1]); con.executescript(sys.argv[2]); con.commit()', db, sql], f.env);
    assert.equal(changed.status, 0, changed.stderr); assert.notEqual(f.gate('knowledge', f.kb).status, 0, sql);
  }
  fs.writeFileSync(db, Buffer.alloc(512)); assert.notEqual(f.gate('knowledge', f.kb).status, 0);
  fs.writeFileSync(db, original);
  const vector = path.join(f.kb, 'vectors/first.bin'), valid = fs.readFileSync(vector);
  for (const bytes of [valid.subarray(0, 4), valid.subarray(0, 12), Buffer.alloc(16)]) {
    fs.writeFileSync(vector, bytes); assert.notEqual(f.gate('knowledge', f.kb).status, 0);
  }
  fs.writeFileSync(vector, valid); assert.equal(f.gate('knowledge', f.kb).status, 0);
});

test('isolated truncation refuses traversal, external symlinks and hardlinks', (t) => {
  const f = fixture(t), isolated = path.join(f.home, 'tmp/kb-probe-case/knowledge');
  const vector = path.join(isolated, 'vectors/x.bin'), outside = path.join(f.root, 'outside');
  write(vector, Buffer.alloc(64)); write(outside, Buffer.alloc(64));
  const truncate = dir => f.gate('truncate-isolated', dir);
  assert.equal(truncate(isolated).status, 0); assert.equal(fs.statSync(vector).size, 32);
  fs.unlinkSync(vector); fs.symlinkSync(outside, vector);
  assert.notEqual(truncate(isolated).status, 0); assert.equal(fs.statSync(outside).size, 64);
  fs.unlinkSync(vector); fs.linkSync(outside, vector);
  assert.notEqual(truncate(isolated).status, 0); assert.equal(fs.statSync(outside).size, 64);
  assert.notEqual(truncate(path.join(f.home, 'tmp/kb-probe-case/../../../.pi/knowledge')).status, 0);
});

test('snapshot refuses general assets saved as a directory or outside link', (t) => {
  const f = fixture(t), mc = path.join(f.home, '.config/cortexkit/magic-context.jsonc');
  for (const shape of ['directory', 'link', 'missing-agents', 'missing-storage']) {
    fs.rmSync(mc, { recursive: true, force: true });
    if (shape === 'directory') fs.mkdirSync(mc);
    else if (shape === 'link') { write(path.join(f.root, 'outside'), '{}'); fs.symlinkSync(path.join(f.root, 'outside'), mc); }
    else write(mc, '{}');
    if (shape === 'missing-agents') fs.unlinkSync(path.join(f.home, '.pi/agent/AGENTS.md'));
    if (shape === 'missing-storage') fs.rmdirSync(path.join(f.home, '.pi/agent/magic-context-storage'));
    const raw = f.restic('backup', path.join(f.home, '.pi/agent'), path.join(f.home, '.config/cortexkit'), '--tag', 'pre-upgrade', '--json');
    assert.equal(raw.status, 0, raw.stderr);
    const id = raw.stdout.trim().split('\n').map(JSON.parse).find(row => row.message_type === 'summary').snapshot_id;
    assert.notEqual(snapshot(f, id, 'general').result.status, 0, shape);
    if (shape === 'missing-agents') write(path.join(f.home, '.pi/agent/AGENTS.md'), 'agents');
  }
});

test('general backup publishes only a restorable snapshot of every required asset', (t) => {
  const f = fixture(t), result = backup(f, 'general');
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout.trim(), /^[a-f0-9]{64}$/);
  const restored = snapshot(f, result.stdout.trim(), 'general');
  assert.equal(restored.result.status, 0, restored.result.stderr);
  assert.equal(fs.readFileSync(path.join(restored.target, f.home, '.pi/agent/AGENTS.md'), 'utf8'), 'agents');
  for (const id of ['latest', '', 'ffffffff']) assert.notEqual(snapshot(f, id, 'general').result.status, 0);
});

test('general assets reject directories, external links, missing files and missing storage', (t) => {
  const f = fixture(t), mc = path.join(f.home, '.config/cortexkit/magic-context.jsonc');
  for (const shape of ['directory', 'link', 'missing']) {
    fs.rmSync(mc, { recursive: true, force: true });
    if (shape === 'directory') fs.mkdirSync(mc);
    if (shape === 'link') { write(path.join(f.root, 'outside'), '{}'); fs.symlinkSync(path.join(f.root, 'outside'), mc); }
    const result = backup(f, 'general');
    assert.notEqual(result.status, 0, shape); assert.equal(result.stdout, '');
  }
  write(mc, '{}');
  for (const file of ['AGENTS.md', 'magic-context-storage']) {
    fs.rmSync(path.join(f.home, '.pi/agent', file), { recursive: true });
    const result = backup(f, 'general'); assert.notEqual(result.status, 0); assert.equal(result.stdout, '');
    if (file === 'AGENTS.md') write(path.join(f.home, '.pi/agent', file), 'agents');
  }
});
