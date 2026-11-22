// /undo 的快照裁剪顺序回归。
//
// 缺陷：snapshot() 写完 manifest 就调用 prune()，而 prune 在项目达到
// KEEP_PER_PROJECT（50）后删除最旧的快照。/undo 先做"恢复前保护快照"再复制原文，
// 因此当用户选择最旧那条时，保护快照触发的 prune 把 pick.file 本身删掉，
// 随后的 copyFileSync 抛 ENOENT：恢复失败，且被选中的快照也丢了。
//
// 这里跑的是真实接线：把 extensions/pi-safety/index.ts 复制到临时目录，
// 配一个只提供 getAgentDir / withFileMutationQueue 的桩包，然后直接调用
// 注册出来的 /undo handler。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXT = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.join(EXT, 'index.ts');
const KEEP = 50;

const tempDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function loadExtension(t) {
  const dir = tempDir(t, 'pi-safety-ext-');
  fs.copyFileSync(SOURCE, path.join(dir, 'index.ts'));
  const pkg = path.join(dir, 'node_modules', '@earendil-works', 'pi-coding-agent');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', type: 'module', exports: './index.js',
  }));
  fs.writeFileSync(path.join(pkg, 'index.js'), [
    'export const getAgentDir = () => process.env.PI_TEST_AGENT_DIR || "/nonexistent-agent-dir";',
    'export const withFileMutationQueue = (fn) => fn();',
  ].join('\n'));
  return import(pathToFileURL(path.join(dir, 'index.ts')).href);
}

/** Register the extension against a stub pi API and return the /undo handler. */
function register(mod) {
  const commands = [];
  mod.default({ registerCommand: (name, spec) => commands.push({ name, spec }), on: () => {} });
  const undo = commands.find((entry) => entry.name === 'undo');
  assert.ok(undo, 'the extension must register /undo');
  return undo.spec.handler;
}

function shotsDir(agentDir, cwd) {
  const key = crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 12);
  return path.join(agentDir, 'extensions', 'pi-safety', 'shots', key);
}

/** Build a project at the cap: KEEP shots, oldest first, all for the same target. */
function buildFullProject(agentDir, cwd, target) {
  const dir = shotsDir(agentDir, cwd);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [];
  for (let i = 0; i < KEEP; i += 1) {
    const index = 1000 + i;
    const file = path.join(dir, String(index) + '-target.snap');
    fs.writeFileSync(file, 'SNAPSHOT-' + i);
    lines.push(JSON.stringify({ index, ts: index, target, file }));
  }
  fs.writeFileSync(path.join(dir, 'manifest.jsonl'), lines.join('\n') + '\n');
  return dir;
}

test('满额时恢复最旧快照不再删除被选中的文件', async (t) => {
  const agentDir = tempDir(t, 'pi-safety-agent-');
  const project = tempDir(t, 'pi-safety-project-');
  process.env.PI_TEST_AGENT_DIR = agentDir;
  t.after(() => { delete process.env.PI_TEST_AGENT_DIR; });

  const handler = register(await loadExtension(t));
  const target = path.join(project, 'notes.md');
  fs.writeFileSync(target, 'CURRENT-CONTENT');
  const dir = buildFullProject(agentDir, project, target);

  const notices = [];
  handler('0', { cwd: project, ui: { notify: (message, level) => notices.push({ message, level }) } });

  assert.equal(fs.readFileSync(target, 'utf8'), 'SNAPSHOT-0', 'the oldest snapshot must be restored');
  assert.ok(!notices.some((entry) => entry.level === 'error'), 'restore must not report an error: ' + JSON.stringify(notices));
  assert.ok(!fs.readdirSync(dir).some((name) => name.endsWith('.restore-tmp')), 'the staged copy must be cleaned up');

  const manifest = fs.readFileSync(path.join(dir, 'manifest.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
  assert.equal(manifest.length, KEEP, 'prune must keep the project at its cap');
});

test('恢复之后仍然可以再 /undo last 撤回这次恢复', async (t) => {
  const agentDir = tempDir(t, 'pi-safety-agent-');
  const project = tempDir(t, 'pi-safety-project-');
  process.env.PI_TEST_AGENT_DIR = agentDir;
  t.after(() => { delete process.env.PI_TEST_AGENT_DIR; });

  const handler = register(await loadExtension(t));
  const target = path.join(project, 'notes.md');
  fs.writeFileSync(target, 'CURRENT-CONTENT');
  buildFullProject(agentDir, project, target);

  const ui = { notify: () => {} };
  handler('0', { cwd: project, ui });
  assert.equal(fs.readFileSync(target, 'utf8'), 'SNAPSHOT-0');

  handler('last', { cwd: project, ui });
  assert.equal(fs.readFileSync(target, 'utf8'), 'CURRENT-CONTENT', 'the guard shot must undo the restore');
});

test('恢复前目标不存在时不写保护快照', async (t) => {
  const agentDir = tempDir(t, 'pi-safety-agent-');
  const project = tempDir(t, 'pi-safety-project-');
  process.env.PI_TEST_AGENT_DIR = agentDir;
  t.after(() => { delete process.env.PI_TEST_AGENT_DIR; });

  const handler = register(await loadExtension(t));
  const target = path.join(project, 'gone.md');
  const dir = buildFullProject(agentDir, project, target);

  handler('49', { cwd: project, ui: { notify: () => {} } });

  assert.equal(fs.readFileSync(target, 'utf8'), 'SNAPSHOT-49');
  const manifest = fs.readFileSync(path.join(dir, 'manifest.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
  assert.equal(manifest.length, KEEP, 'no guard shot when the target is absent, so the count stays at the cap');
});
