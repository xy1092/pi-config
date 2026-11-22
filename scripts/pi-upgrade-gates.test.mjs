import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATES = process.env.PI_UPGRADE_GATES || path.join(AGENT, 'scripts/pi-upgrade-gates.py');
const baseline = process.env.PI_UPGRADE_GATES_REF
  ? spawnSync('git', ['show', process.env.PI_UPGRADE_GATES_REF + ':scripts/pi-upgrade-gates.py'], { cwd: AGENT, encoding: 'utf8' }) : null;
if (baseline) assert.equal(baseline.status, 0, baseline.stderr);
const gateArgs = baseline ? ['-c', baseline.stdout] : [GATES];
const loadGate = baseline ? 'g={"__name__":"gate"}; exec(' + JSON.stringify(baseline.stdout) + ',g)'
  : 'g=runpy.run_path(' + JSON.stringify(GATES) + ')';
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
  write(path.join(home, '.pi/agent/magic-context-storage/state.sqlite'), 'state');
  write(path.join(home, '.pi/agent/magic-context-storage/empty'), '');
  fs.mkdirSync(kb, { recursive: true });
  const env = { ...process.env, HOME: home, TMPDIR: parent, RESTIC_PASSWORD: 'isolated-fixture',
    RESTIC_CACHE_DIR: path.join(root, 'cache'), PYTHONOPTIMIZE: '1' };
  const gate = (...args) => run('python3', [...gateArgs, ...args], env);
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
function heldDatabase(f, setup, args) {
  return run('python3', ['-c', ['import sqlite3,sys,subprocess',
    'con=sqlite3.connect(sys.argv[1])', ...setup,
    'result=subprocess.run(sys.argv[2:]); sys.exit(result.returncode)',
  ].join('\n'), path.join(f.kb, 'knowledge.db'), ...args], f.env);
}

test('review-sol-5: committed WAL schema is validated in backup and restored snapshots', (t) => {
  const f = fixture(t); database(f);
  const setup = ['con.execute("pragma journal_mode=wal")',
    'con.execute("update schema_version set version=6")', 'con.commit()'];
  const bad = heldDatabase(f, setup, ['python3', ...gateArgs, 'backup', '--repo', f.repo, '--profile', 'knowledge']);
  assert.notEqual(bad.status, 0, bad.stderr); assert.equal(bad.stdout, ''); assert.match(bad.stderr, /schema_version/);
  const raw = heldDatabase(f, setup, ['restic', '-r', f.repo, 'backup', f.kb, f.settings,
    '--tag', 'pre-knowledge-upgrade', '--json']);
  assert.equal(raw.status, 0, raw.stderr);
  const id = raw.stdout.trim().split('\n').map(JSON.parse).find(row => row.message_type === 'summary').snapshot_id;
  const restored = snapshot(f, id, 'knowledge').result;
  assert.notEqual(restored.status, 0); assert.match(restored.stderr, /schema_version/);
  const valid = heldDatabase(f, ['con.execute("pragma journal_mode=wal")',
    'con.execute("update schema_version set version=5")', 'con.execute("pragma user_version=42")', 'con.commit()'],
  ['restic', '-r', f.repo, 'backup', f.kb, f.settings, '--tag', 'pre-knowledge-upgrade', '--json']);
  assert.equal(valid.status, 0, valid.stderr);
  const validId = valid.stdout.trim().split('\n').map(JSON.parse).find(row => row.message_type === 'summary').snapshot_id;
  assert.equal(snapshot(f, validId, 'knowledge').result.status, 0);
  const activated = f.gate('restore-knowledge', '--repo', f.repo, '--id', validId);
  assert.equal(activated.status, 0, activated.stderr);
  const version = run('python3', ['-c', 'import sqlite3,sys; print(sqlite3.connect(sys.argv[1]).execute("pragma user_version").fetchone()[0])',
    path.join(f.kb, 'knowledge.db')], f.env);
  assert.equal(version.stdout.trim(), '42', 'activation must retain committed WAL pages');
});

test('review-sol-5: every MC member, including empty files, is fixed before scanning', (t) => {
  for (const name of ['state.sqlite', 'empty']) {
    const f = fixture(t), storage = path.join(f.home, '.pi/agent/magic-context-storage');
    beforeBackup(f, 'pathlib.Path(' + JSON.stringify(path.join(storage, name)) + ').unlink(missing_ok=True)');
    const bad = backup(f, 'general'); assert.notEqual(bad.status, 0, name); assert.equal(bad.stdout, '');
    const raw = f.restic('backup', path.dirname(storage), path.join(f.home, '.config/cortexkit'), '--tag', 'pre-upgrade', '--json');
    const id = raw.stdout.trim().split('\n').map(JSON.parse).find(row => row.message_type === 'summary').snapshot_id;
    if (name === 'state.sqlite') assert.notEqual(snapshot(f, id, 'general').result.status, 0);
  }
});

test('review-sol-5: general configuration restores packages without a knowledge pin', (t) => {
  const f = fixture(t); write(f.settings, '{"packages":[]}');
  const saved = backup(f, 'general'); assert.equal(saved.status, 0, saved.stderr);
  const restored = snapshot(f, saved.stdout.trim(), 'general');
  assert.equal(restored.result.status, 0, restored.result.stderr);
  const source = path.join(restored.target, f.settings);
  write(f.settings, PIN);
  const result = f.gate('restore-config', '--source', source, '--target', f.settings);
  assert.equal(result.status, 0, result.stderr); assert.equal(fs.readFileSync(f.settings, 'utf8'), '{"packages":[]}');
  write(source, '{"packages":[],"defaultProjectTrust":"always"}');
  assert.notEqual(f.gate('restore-config', '--source', source, '--target', f.settings).status, 0);
});

test('review-sol-5: configuration refuses access and default ACLs before replacement', (t) => {
  const f = fixture(t), source = path.join(f.root, 'source'); write(source, PIN);
  for (const location of ['target', 'parent']) {
    const directory = path.join(f.root, location); fs.mkdirSync(directory);
    const target = path.join(directory, 'settings.json'); write(target, 'old', 0o640);
    const acl = run('setfacl', ['-m', location === 'target' ? 'u:65534:r--' : 'd:u:65534:r--',
      location === 'target' ? target : directory], f.env);
    assert.equal(acl.status, 0, acl.stderr);
    const before = run('getfacl', ['-cp', target], f.env).stdout;
    const result = f.gate('restore-config', '--source', source, '--target', target);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /ACL/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'old');
    assert.equal(run('getfacl', ['-cp', target], f.env).stdout, before);
  }
});

test('review-sol-5: active SQLite writers prevent knowledge replacement', (t) => {
  const f = fixture(t); database(f); const saved = backup(f, 'knowledge'); assert.equal(saved.status, 0, saved.stderr);
  const original = fs.readFileSync(path.join(f.kb, 'knowledge.db'));
  write(f.settings, '{"packages":["npm:pi-knowledge@0.15.0"]}');
  for (const wal of [false, true]) {
    const result = heldDatabase(f, [...(wal ? ['con.execute("pragma journal_mode=wal")'] : []),
      'con.execute("BEGIN IMMEDIATE")', 'con.execute("pragma user_version=42")'],
    ['python3', ...gateArgs, 'restore-knowledge', '--repo', f.repo, '--id', saved.stdout.trim()]);
    assert.notEqual(result.status, 0); assert.match(result.stderr, /占用|退出所有 Pi/);
    assert.match(fs.readFileSync(f.settings, 'utf8'), /0\.15\.0/);
    assert.equal(fs.readdirSync(path.dirname(f.kb)).some(n => n.includes('pre-restore')), false);
  }
  assert.equal(original.length, fs.statSync(path.join(f.kb, 'knowledge.db')).size);
});

test('review-sol-5: SIGINT and SIGKILL after config replacement keep both resources recoverable', (t) => {
  for (const interruption of ['SIGINT', 'SIGKILL', 'SIGKILL-park', 'SIGKILL-activate', 'exception']) {
    const f = fixture(t); database(f); const saved = backup(f, 'knowledge'); assert.equal(saved.status, 0, saved.stderr);
    assert.equal(run('python3', ['-c', 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("update schema_version set version=6"); c.commit()',
      path.join(f.kb, 'knowledge.db')], f.env).status, 0);
    const original = fs.readFileSync(path.join(f.kb, 'knowledge.db'));
    write(f.settings, '{"packages":["npm:pi-knowledge@0.15.0"]}');
    const injected = ['import runpy,sys,os,signal', loadGate,
      'original=os.replace', 'def replace(src,dst):', ' original(src,dst)',
      interruption === 'exception' ? ' raise KeyboardInterrupt()'
        : interruption.startsWith('SIGKILL-') ? ' pass' : ' os.kill(os.getpid(),signal.' + interruption + ')',
      'os.replace=replace',
      ...(interruption.startsWith('SIGKILL-') ? ['rename_original=os.rename', 'def rename(src,dst):',
        ' rename_original(src,dst)', ' if str(' + (interruption.endsWith('park') ? 'src' : 'dst') + ')=='
          + JSON.stringify(f.kb) + ': os.kill(os.getpid(),signal.SIGKILL)', 'os.rename=rename'] : []),
      'sys.argv=[' + JSON.stringify(GATES) + ',"restore-knowledge","--repo",'
        + JSON.stringify(f.repo) + ',"--id",' + JSON.stringify(saved.stdout.trim()) + ']', 'g["main"]()'];
    const result = run('python3', ['-c', injected.join('\n')], f.env);
    assert.notEqual(result.status, 0, interruption);
    if (interruption.startsWith('SIGKILL')) {
      assert.equal(fs.existsSync(path.join(f.home, '.pi/knowledge-restore.json')), true);
      if (fs.existsSync(f.kb)) {
        const busy = heldDatabase(f, ['con.execute("BEGIN IMMEDIATE")'],
          ['python3', ...gateArgs, 'restore-knowledge', '--repo', f.repo, '--id', saved.stdout.trim()]);
        assert.notEqual(busy.status, 0); assert.match(busy.stderr, /占用/);
        assert.equal(fs.existsSync(path.join(f.home, '.pi/knowledge-restore.json')), true);
      }
      const recovery = f.gate('restore-knowledge', '--repo', f.repo, '--id', saved.stdout.trim());
      assert.notEqual(recovery.status, 0); assert.match(recovery.stderr, /按日志恢复/);
    }
    const dbOld = fs.readFileSync(path.join(f.kb, 'knowledge.db')).equals(original);
    const configOld = fs.readFileSync(f.settings, 'utf8').includes('0.15.0');
    assert.equal(dbOld, configOld, interruption + ': database and config must belong to the same version');
    if (interruption !== 'SIGINT') assert.equal(dbOld, true);
    assert.equal(fs.existsSync(path.join(f.home, '.pi/knowledge-restore.json')), false);
  }
});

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
  const fresh = path.join(f.root, 'fresh.test.mjs'), conflict = path.join(f.root, 'conflict.test.mjs');
  write(fresh, 'fresh'); write(conflict, 'conflict'); write(conflict + '.bak', 'occupied');
  assert.notEqual(f.gate('archive-check', f.root, path.basename(fresh), path.basename(conflict)).status, 0);
  assert.equal(fs.readFileSync(fresh, 'utf8'), 'fresh'); assert.equal(fs.existsSync(fresh + '.bak'), false);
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
  const liveDb = path.join(f.kb, 'knowledge.db'), original = fs.readFileSync(liveDb);
  write(f.settings, JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }));
  for (const failure of ['swap', 'backup', 'stage', 'replace']) {
    const program = ['import runpy,sys,os,shutil', 'g=runpy.run_path(' + JSON.stringify(GATES) + ')',
      'def fail(*args,**kwargs): raise OSError("injected failure")'];
    if (failure === 'swap') program.push('original=os.rename',
      'def rename(src,dst):',
      ' if str(dst)==' + JSON.stringify(f.kb) + ' and ".pre-restore." not in str(src): fail()',
      ' return original(src,dst)', 'os.rename=rename');
    if (failure === 'backup') program.push('shutil.copy2=fail');
    if (failure === 'stage') program.push('original_sync=os.fsync; calls=0',
      'def sync(fd):', ' global calls', ' calls+=1',
      ' if calls==1: fail()', ' return original_sync(fd)', 'os.fsync=sync');
    if (failure === 'replace') program.push('os.replace=fail');
    program.push('sys.argv=[' + JSON.stringify(GATES) + ',"restore-knowledge","--repo",' + JSON.stringify(f.repo)
      + ',"--id",' + JSON.stringify(saved.stdout.trim()) + ']', 'g["main"]()');
    const r = run('python3', ['-c', program.join('\n')], f.env); assert.notEqual(r.status, 0, failure);
    assert.deepEqual(fs.readFileSync(liveDb), original, failure);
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
    if (shape === 'missing-storage') fs.rmSync(path.join(f.home, '.pi/agent/magic-context-storage'), { recursive: true });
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
  assert.equal(fs.statSync(path.join(restored.target, f.home, '.pi/agent/magic-context-storage/empty')).size, 0);
  fs.renameSync(path.join(f.home, '.pi/agent/magic-context-storage/state.sqlite'),
    path.join(f.home, '.pi/agent/magic-context-storage/context.db'));
  assert.equal(backup(f, 'general').status, 0, 'context.db is the actual production state filename');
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

/** Run the gate while this process holds the rollback lock itself. */
function withHeldLock(f, args) {
  return run('python3', ['-c', ['import fcntl,os,subprocess,sys',
    'fd=os.open(sys.argv[1], os.O_RDWR|os.O_CREAT, 0o600)',
    'fcntl.flock(fd, fcntl.LOCK_EX|fcntl.LOCK_NB)',
    'sys.exit(subprocess.run(sys.argv[2:]).returncode)',
  ].join('\n'), path.join(f.home, '.pi/knowledge-restore.lock'), ...args], f.env);
}

test('review-sol-6: only the rollback lock holder may write or delete the journal', (t) => {
  // The review's pair: A wrote the journal and paused, B "recovered from" that journal and
  // deleted it, A then swapped libraries and was killed - schema 5, config 0.15.0, no journal.
  const f = fixture(t); database(f); const saved = backup(f, 'knowledge'); assert.equal(saved.status, 0, saved.stderr);
  const journal = path.join(f.home, '.pi', 'knowledge-restore.json');
  const suffix = 'a'.repeat(32), old = path.join(f.home, '.pi', 'knowledge.pre-restore.' + suffix);
  fs.cpSync(f.kb, old, { recursive: true });
  write(journal, JSON.stringify({ suffix, settings_existed: true }));
  write(f.settings, '{"packages":["npm:pi-knowledge@0.15.0"]}');
  const live = fs.readFileSync(path.join(f.kb, 'knowledge.db'));
  const rollback = ['restore-knowledge', '--repo', f.repo, '--id', saved.stdout.trim()];
  const blocked = withHeldLock(f, ['python3', ...gateArgs, ...rollback]);
  assert.notEqual(blocked.status, 0, 'a second rollback must not touch the holder journal');
  assert.match(blocked.stderr, /另一个回滚进程/);
  assert.equal(fs.existsSync(journal), true, 'the journal belongs to the holder');
  assert.equal(fs.existsSync(old), true);
  assert.deepEqual(fs.readFileSync(path.join(f.kb, 'knowledge.db')), live);
  assert.match(fs.readFileSync(f.settings, 'utf8'), /0\.15\.0/);
  // Positive control: once the holder exits, the same command is the one that recovers the journal.
  const recovered = f.gate(...rollback);
  assert.notEqual(recovered.status, 0); assert.match(recovered.stderr, /按日志恢复/);
  assert.equal(fs.existsSync(journal), false);
});

test('review-sol-6: an active WAL reader blocks the rollback until it is forced', (t) => {
  // `BEGIN EXCLUSIVE` cannot stop a WAL reader: the reader kept in_transaction=True and read
  // user_version=74 after the gate exited 0 and swapped the library. The precondition is
  // observable state (no -shm, empty -wal), and --force-after-stop is the explicit override.
  const f = fixture(t); database(f); const saved = backup(f, 'knowledge'); assert.equal(saved.status, 0, saved.stderr);
  write(f.settings, '{"packages":["npm:pi-knowledge@0.15.0"]}');
  const live = fs.statSync(path.join(f.kb, 'knowledge.db')).ino;
  const rollback = ['restore-knowledge', '--repo', f.repo, '--id', saved.stdout.trim()];
  const reader = ['con.execute("pragma journal_mode=wal")',
    'con.execute("update schema_version set version=6")', 'con.commit()',
    'con.execute("begin")', 'con.execute("select count(*) from chunks").fetchone()'];
  const blocked = heldDatabase(f, reader, ['python3', ...gateArgs, ...rollback]);
  assert.notEqual(blocked.status, 0); assert.match(blocked.stderr, /WAL 活动迹象/);
  assert.equal(fs.readdirSync(path.dirname(f.kb)).some(n => n.includes('pre-restore')), false);
  assert.equal(fs.statSync(path.join(f.kb, 'knowledge.db')).ino, live,
    'the live database must not be swapped while a reader is transacting');
  assert.match(fs.readFileSync(f.settings, 'utf8'), /0\.15\.0/);
  const forced = heldDatabase(f, reader, ['python3', ...gateArgs, ...rollback, '--force-after-stop']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(fs.readFileSync(f.settings, 'utf8'), PIN);
  assert.equal(fs.readdirSync(path.dirname(f.kb)).filter(n => n.includes('knowledge.pre-restore.')).length, 1);
  assert.equal(fs.existsSync(path.join(f.home, '.pi', 'knowledge-restore.json')), false);
});

test('review-sol-6: a checkpointed zero-byte WAL is a still-required member', (t) => {
  // `wal_checkpoint(TRUNCATE)` returns (0,0,0) and leaves a zero-byte -wal; the production
  // library has one. It is neither an error nor an optional member.
  const setup = ['con.execute("pragma journal_mode=wal")',
    'con.execute("update schema_version set version=5")', 'con.commit()',
    'con.execute("pragma wal_checkpoint(TRUNCATE)")'];
  const f = fixture(t); database(f);
  const wal = path.join(f.kb, 'knowledge.db-wal');
  const shape = heldDatabase(f, [...setup, 'print(__import__("os").stat(' + JSON.stringify(wal) + ').st_size)'], ['true']);
  assert.equal(shape.stdout.trim(), '0', 'the fixture must really have a checkpointed zero-byte WAL');
  const good = heldDatabase(f, setup, ['python3', ...gateArgs, 'backup', '--repo', f.repo, '--profile', 'knowledge']);
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout.trim(), /^[a-f0-9]{64}$/);
  // The same member stays required: a WAL that disappears after preflight fails the snapshot check.
  const missing = fixture(t); database(missing);
  beforeBackup(missing, 'pathlib.Path(' + JSON.stringify(path.join(missing.kb, 'knowledge.db-wal'))
    + ').unlink(missing_ok=True)');
  const bad = heldDatabase(missing, setup,
    ['python3', ...gateArgs, 'backup', '--repo', missing.repo, '--profile', 'knowledge']);
  assert.notEqual(bad.status, 0); assert.equal(bad.stdout, ''); assert.match(bad.stderr, /快照缺少计划文件成员/);
});

test('review-sol-6: a snapshot with a valid WAL and no SHM verifies', (t) => {
  // The verifier opened the database and created -shm itself, then listed it as a required
  // member, so a real restore failed with "快照缺少计划文件成员". -shm is rebuilt on open.
  const f = fixture(t); database(f);
  const setup = ['con.execute("pragma journal_mode=wal")',
    'con.execute("update schema_version set version=5")', 'con.commit()',
    'con.execute("pragma user_version=7")', 'con.commit()'];
  const raw = heldDatabase(f, setup, ['restic', '-r', f.repo, 'backup', f.kb, f.settings,
    '--tag', 'pre-knowledge-upgrade', '--exclude', path.join(f.kb, 'knowledge.db-shm'), '--json']);
  assert.equal(raw.status, 0, raw.stderr);
  const id = raw.stdout.trim().split('\n').map(JSON.parse).find(row => row.message_type === 'summary').snapshot_id;
  const restored = snapshot(f, id, 'knowledge');
  assert.equal(restored.result.status, 0, restored.result.stderr);
  // And the WAL the snapshot does hold is really restored, not silently dropped with the SHM.
  const version = run('python3', ['-c',
    'import sqlite3,sys; print(sqlite3.connect(sys.argv[1]).execute("pragma user_version").fetchone()[0])',
    path.join(restored.target, f.kb, 'knowledge.db')], f.env);
  assert.equal(version.stdout.trim(), '7', 'committed WAL pages must survive a snapshot without -shm');
});

test('review-sol-6: a source ACL fails the restore instead of being stripped', (t) => {
  // The old gate only looked at the target: a source with group::--- and a named reader was
  // copied as 0640, so the target group went from no access to group::r--.
  const f = fixture(t), source = path.join(f.root, 'source'); write(source, PIN, 0o640);
  const acl = run('setfacl', ['-m', 'g::---,u:65534:r--', source], f.env);
  assert.equal(acl.status, 0, acl.stderr);
  const target = path.join(f.root, 'target'); write(target, 'old', 0o640);
  const before = run('getfacl', ['-cp', target], f.env).stdout;
  const result = f.gate('restore-config', '--source', source, '--target', target);
  assert.notEqual(result.status, 0); assert.match(result.stderr, /ACL/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'old');
  assert.equal(run('getfacl', ['-cp', target], f.env).stdout, before,
    'the target must not be silently widened when the source ACL is refused');
  // Positive control: the same bytes without an ACL restore, so the check is about the ACL.
  const clean = path.join(f.root, 'clean'); write(clean, PIN, 0o640);
  const ok = f.gate('restore-config', '--source', clean, '--target', target);
  assert.equal(ok.status, 0, ok.stderr); assert.equal(fs.readFileSync(target, 'utf8'), PIN);
});

test('review-sol-6: a symlinked asset directory is resolved, not refused', (t) => {
  // `~/.config/cortexkit` is a symlink on this machine: the general backup failed the "ordinary
  // asset directory" preflight and sync-config refused the source before the same-inode check.
  // Restic archives a symlink as a link, so the resolved path is what gets archived.
  const f = fixture(t), real = path.join(f.root, 'cortexkit-real');
  fs.mkdirSync(real); write(path.join(real, 'magic-context.jsonc'), '{}');
  const linked = path.join(f.home, '.config/cortexkit');
  fs.rmSync(linked, { recursive: true }); fs.symlinkSync(real, linked);
  const saved = backup(f, 'general'); assert.equal(saved.status, 0, saved.stderr);
  const restored = snapshot(f, saved.stdout.trim(), 'general');
  assert.equal(restored.result.status, 0, restored.result.stderr);
  assert.equal(fs.readFileSync(path.join(restored.target, real, 'magic-context.jsonc'), 'utf8'), '{}');
  const copy = path.join(f.root, 'repo-copy'); write(copy, '{"stale":true}');
  const synced = f.gate('sync-config', path.join(linked, 'magic-context.jsonc'), copy);
  assert.equal(synced.status, 0, synced.stderr); assert.equal(fs.readFileSync(copy, 'utf8'), '{}');
  // The same-inode rule still uses the resolved paths: a hardlink pair is one file.
  const hard = path.join(f.root, 'hardlink'); fs.linkSync(copy, hard);
  const same = f.gate('sync-config', copy, hard);
  assert.equal(same.status, 0, same.stderr); assert.match(same.stdout, /是同一个文件/);
  // A symlinked *file* is still refused, so resolution cannot be used to smuggle a link in.
  const fileLink = path.join(f.root, 'file-link'); fs.symlinkSync(copy, fileLink);
  assert.notEqual(f.gate('sync-config', fileLink, path.join(f.root, 'third')).status, 0);
});

test('review-sol-6: an archive batch is judged as a whole before any rename', (t) => {
  // `archive-check DIR x x.bak` used to exit 0 with x -> x.bak and leave x.bak.bak behind, so
  // the very same command failed on its second run.
  const f = fixture(t), dir = path.join(f.root, 'archive'); fs.mkdirSync(dir);
  write(path.join(dir, 'x'), 'x'); write(path.join(dir, 'x.bak.bak'), 'stale');
  const partial = f.gate('archive-check', dir, 'x', 'x.bak');
  assert.notEqual(partial.status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'x'), 'utf8'), 'x');
  assert.equal(fs.existsSync(path.join(dir, 'x.bak')), false);
  // A batch naming x and x.bak at once conflicts with itself, whichever order it is given in.
  const self = path.join(f.root, 'self'); fs.mkdirSync(self); write(path.join(self, 'y'), 'y');
  for (const batch of [['y', 'y.bak'], ['y.bak', 'y']]) {
    assert.notEqual(f.gate('archive-check', self, ...batch).status, 0, batch.join(' '));
    assert.equal(fs.existsSync(path.join(self, 'y.bak')), false);
    assert.equal(fs.readFileSync(path.join(self, 'y'), 'utf8'), 'y');
  }
  // Positive control: a clean batch is applied, and re-running it stays idempotent.
  assert.equal(f.gate('archive-check', self, 'y').status, 0);
  assert.equal(fs.readFileSync(path.join(self, 'y.bak'), 'utf8'), 'y');
  assert.equal(f.gate('archive-check', self, 'y').status, 0);
});

test('review-sol-6: a generation must resolve to a system tree, not to a plain file', (t) => {
  // `system -> system-2-link` pointing at a regular file still printed current=2 highest=2
  // and let `test --rollback` run.
  const f = fixture(t), profile = path.join(f.root, 'profiles'), store = path.join(f.root, 'store');
  fs.mkdirSync(profile);
  const tree = (name, kind) => {
    const at = path.join(store, name);
    if (kind === 'file') { write(at, 'not a system tree'); return at; }
    write(path.join(at, 'nixos'), 'nixos'); write(path.join(at, 'kernel'), 'kernel');
    return at;
  };
  fs.symlinkSync(tree('generation-1', 'dir'), path.join(profile, 'system-1-link'));
  fs.symlinkSync(tree('plain-2', 'file'), path.join(profile, 'system-2-link'));
  fs.symlinkSync(path.join(profile, 'system-2-link'), path.join(profile, 'system'));
  const bogus = f.gate('nix-check', profile);
  assert.notEqual(bogus.status, 0, 'a plain file is not a generation');
  assert.doesNotMatch(bogus.stdout, /current=2 highest=2/);
  // Positive control: the same layout with a real system tree passes.
  fs.unlinkSync(path.join(profile, 'system-2-link'));
  fs.symlinkSync(tree('generation-2', 'dir'), path.join(profile, 'system-2-link'));
  const accepted = f.gate('nix-check', profile);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /current=2 highest=2/);
  // A current link that does not name a generation is refused as well.
  fs.unlinkSync(path.join(profile, 'system'));
  fs.symlinkSync(path.join(profile, 'somewhere-else'), path.join(profile, 'system'));
  assert.notEqual(f.gate('nix-check', profile).status, 0);
  // nix-active still compares the running system with the highest non-current generation.
  fs.unlinkSync(path.join(profile, 'system'));
  fs.symlinkSync(path.join(profile, 'system-2-link'), path.join(profile, 'system'));
  const active = path.join(f.root, 'current-system');
  fs.symlinkSync(path.join(store, 'generation-1'), active);
  const one = f.gate('nix-active', profile, active);
  assert.equal(one.status, 0, one.stderr); assert.match(one.stdout, /active=.*generation-1/);
  fs.unlinkSync(active); fs.symlinkSync(path.join(store, 'generation-2'), active);
  assert.notEqual(f.gate('nix-active', profile, active).status, 0);
});
