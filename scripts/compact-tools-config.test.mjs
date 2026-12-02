// compact-tools.json 的加载测试。
//
// 两份证据：
//   1. 用已装 pi-compact-tools 自己的解析代码（mergeConfig / loadConfig）把仓库里的
//      compact-tools.json 跑一遍。包里的 config 模块只额外依赖 Pi 的 getAgentDir，
//      测试把源文件复制到临时目录并配一个只导出 getAgentDir 的桩包，跑的就是真解析器。
//   2. 有条件时再让真 Pi 二进制在隔离的 HOME 里加载同一个文件：加载会打印
//      `[compact-tools] <path>: <message>` 警告，没有警告才算能加载。
//      pi 不在 PATH 上（例如 CI 容器）就跳过这一条。
//
// 断言只看解析结果（style / previewLines / 折叠与排除的工具名），不依赖 TUI 渲染。

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(AGENT, 'compact-tools.json');
const PACKAGE = path.join(AGENT, 'npm', 'node_modules', 'pi-compact-tools');

const tempDir = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/**
 * Copy the package's config parser next to a stub of the Pi package and return
 * loadConfig(cwd, trusted) bound to a temp agent dir.
 */
async function loadParser(t, agentDir) {
  const root = tempDir(t, 'compact-tools-loader-');
  for (const name of ['compact-tools-config.ts', 'compact-tools-types.ts']) {
    fs.copyFileSync(path.join(PACKAGE, 'extensions', name), path.join(root, name));
  }
  const stub = path.join(root, 'node_modules', '@earendil-works', 'pi-coding-agent');
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', type: 'module', exports: './index.js',
  }));
  fs.writeFileSync(path.join(stub, 'index.js'),
    'export const CONFIG_DIR_NAME = ".pi";\n'
    + 'export const getAgentDir = () => process.env.PI_TEST_AGENT_DIR;\n');
  const warnings = [];
  const originalError = console.error;
  console.error = (...args) => warnings.push(args.join(' '));
  t.after(() => { console.error = originalError; });
  process.env.PI_TEST_AGENT_DIR = agentDir;
  t.after(() => { delete process.env.PI_TEST_AGENT_DIR; });
  const module = await import(pathToFileURL(path.join(root, 'compact-tools-config.ts')).href);
  return { loadConfig: module.loadConfig, DEFAULT_CONFIG: module.DEFAULT_CONFIG, warnings };
}

/** A temp agent dir holding one compact-tools.json. */
function agentDirWith(t, config) {
  const agentDir = tempDir(t, 'compact-tools-agent-');
  fs.writeFileSync(path.join(agentDir, 'compact-tools.json'),
    typeof config === 'string' ? config : JSON.stringify(config));
  return agentDir;
}

const shipped = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));

test('the shipped compact-tools.json loads without a single warning', async (t) => {
  const { loadConfig, warnings } = await loadParser(t, agentDirWith(t, shipped));
  const resolved = loadConfig();
  assert.deepEqual(warnings, [], 'pi-compact-tools must not warn about the shipped config');

  // Style: compact rows; normal mode keeps every tool row.
  assert.equal(resolved.style, 'compact');
  assert.equal(resolved.mode, 'normal');

  // Fold width: an 8-line preview instead of the package default of 10.
  assert.equal(resolved.previewLines, 8);
  assert.notEqual(resolved.previewLines, 10);

  // Every built-in this deployment uses is drawn by pi-compact-tools, edit included.
  for (const tool of ['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls']) {
    assert.ok(resolved.tools.includes(tool), tool + ' must use compact rendering');
  }

  // edit is the one built-in that must NOT start collapsed.
  assert.equal(resolved.auto_compact.edit, false);
  assert.equal(resolved.auto_compact.bash, true);
  assert.equal(resolved.auto_compact.read, true);

  // Custom tools get a bounded preview rather than a fully hidden row. auto_compact is true as of
  // the 2026-12-02 switch: extension tools now produce the same compact rows as the built-ins.
  assert.equal(resolved.custom_tools.enabled, true);
  assert.equal(resolved.custom_tools.auto_compact, true);

  // ...except the interactive and delegation tools, which keep Pi's own renderer.
  const excluded = resolved.custom_tools.exclude;
  // Names come from the installed packages, not from akis-pi: pi-native-questions registers
  // ask_user_question; pi-subagents registers subagent and bg_wait; the intercom channel
  // registers contact_supervisor and subagent_supervisor. `subagents_enable` is the
  // delegation loader pi-subagents registers itself
  // (npm/node_modules/pi-subagents/src/extension/tool-activation.js:7 LOADER_NAME,
  // registered at :142) - the collapse list matches on the exact tool name
  // (pi-compact-tools extensions/compact-tools.ts:552
  // `customTools.exclude.includes(row.toolName)`), so a missing entry is not a prefix match.
  assert.deepEqual(excluded,
    ['ask_user_question', 'subagent', 'subagents_enable', 'bg_wait', 'contact_supervisor', 'subagent_supervisor']);

  // Negative case: the loader name must be in the list, and the list must be what the config
  // parser produced (not a copy that happens to be sorted differently).
  assert.ok(excluded.includes('subagents_enable'), 'subagents_enable must be excluded from collapsing');
  const registered = fs.readdirSync(path.join(AGENT, 'npm', 'node_modules', 'pi-subagents', 'src', 'extension'))
    .map((name) => fs.readFileSync(path.join(AGENT, 'npm', 'node_modules', 'pi-subagents', 'src', 'extension', name), 'utf8'))
    .join('\n');
  assert.match(registered, /subagents_enable/, 'the installed pi-subagents source must still name the loader');
});

test('an unknown style, a string tools list and previewLines 0 all warn and fall back', async (t) => {
  const { loadConfig, DEFAULT_CONFIG, warnings } = await loadParser(t, agentDirWith(t, {
    style: 'claude-code', mode: 'quiet', previewLines: 0, tools: 'edit',
  }));
  const resolved = loadConfig();
  assert.equal(warnings.length, 4, 'one warning per invalid field: ' + warnings.join(' | '));
  assert.match(warnings.join('\n'), /mode must be one of/);
  assert.match(warnings.join('\n'), /style must be one of/);
  assert.match(warnings.join('\n'), /tools must be an array/);
  assert.match(warnings.join('\n'), /previewLines must be 1–100/);
  // Fall back to the package defaults, not to a half-applied config.
  assert.equal(resolved.style, DEFAULT_CONFIG.style);
  assert.equal(resolved.mode, DEFAULT_CONFIG.mode);
  assert.equal(resolved.previewLines, DEFAULT_CONFIG.previewLines);
  assert.deepEqual(resolved.tools, DEFAULT_CONFIG.tools);
});

test('a malformed compact-tools.json warns and loads the defaults', async (t) => {
  const { loadConfig, DEFAULT_CONFIG, warnings } = await loadParser(t, agentDirWith(t, '{ "style": '));
  const resolved = loadConfig();
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /compact-tools\.json/);
  assert.equal(resolved.previewLines, DEFAULT_CONFIG.previewLines);
  assert.equal(resolved.style, DEFAULT_CONFIG.style);
});

test('the real Pi binary loads the shipped file with no compact-tools warning', (t) => {
  const extension = path.join(PACKAGE, 'extensions', 'compact-tools.ts');
  if (!fs.existsSync(extension)) t.skip('pi-compact-tools is not installed');
  const home = tempDir(t, 'compact-tools-pi-home-');
  const agentDir = path.join(home, '.pi', 'agent');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.copyFileSync(CONFIG, path.join(agentDir, 'compact-tools.json'));

  const run = () => spawnSync('pi', ['--list-models', 'deepseek', '--no-session', '-e', extension], {
    encoding: 'utf8', timeout: 120000, env: { ...process.env, HOME: home },
  });
  const ok = run();
  if (ok.error && ok.error.code === 'ENOENT') {
    t.skip('pi is not on PATH');
    return;
  }
  const output = String(ok.stdout || '') + String(ok.stderr || '');
  assert.doesNotMatch(output, /\[compact-tools\]/, 'the shipped config must load cleanly:\n' + output);

  // Control: the same real loader does warn about a bad value, so the silence above
  // is evidence of a clean parse rather than of a check that never runs.
  fs.writeFileSync(path.join(agentDir, 'compact-tools.json'), JSON.stringify({ previewLines: 0 }));
  const bad = run();
  const badOutput = String(bad.stdout || '') + String(bad.stderr || '');
  assert.match(badOutput, /\[compact-tools\].*previewLines must be 1–100/);
});
