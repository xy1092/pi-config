// 常驻记忆的四条单测（注册 / 清洗 / 截断 / IO 错误）。
//
// 为什么复制源文件到临时目录：extensions/resident-memory.ts 里的
// `import { getAgentDir } from "@earendil-works/pi-coding-agent"` 在 Pi 进程里有该包，
// 在 `node --test` 里没有。复制后的文件与仓库内源码逐字节相同，并在临时目录里放一个
// 只导出 getAgentDir 的桩包，这样跑的是真实的 hook/命令接线，而不是另写一份假接线。
//
// 断言只针对结构、字符数与是否截断，从不把记忆正文写进测试输出。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXT = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.join(EXT, 'resident-memory-core.ts');

const core = await import(pathToFileURL(CORE).href);

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resident-memory-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Copy the real extension next to a stub of the Pi package and import it. */
async function loadExtension(t) {
  const dir = tempDir(t);
  for (const name of ['resident-memory.ts', 'resident-memory-core.ts']) {
    fs.copyFileSync(path.join(EXT, name), path.join(dir, name));
  }
  const pkg = path.join(dir, 'node_modules', '@earendil-works', 'pi-coding-agent');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@earendil-works/pi-coding-agent', type: 'module', exports: './index.js',
  }));
  fs.writeFileSync(path.join(pkg, 'index.js'),
    'export const getAgentDir = () => process.env.PI_TEST_AGENT_DIR || "/nonexistent-agent-dir";\n');
  return import(pathToFileURL(path.join(dir, 'resident-memory.ts')).href);
}

const setEnv = (t, values) => {
  for (const [key, value] of Object.entries(values)) {
    const before = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
};

test('注册：hook 与 /resident-memory 挂上，且每轮先删旧 section', async (t) => {
  const mod = await loadExtension(t);
  const hooks = new Map();
  const commands = new Map();
  mod.default({
    on: (name, handler) => hooks.set(name, handler),
    registerCommand: (name, definition) => commands.set(name, definition),
  });

  assert.equal(typeof hooks.get('before_agent_start'), 'function');
  const command = commands.get('resident-memory');
  assert.ok(command, 'the /resident-memory command must be registered');
  assert.equal(typeof command.handler, 'function');

  const dir = tempDir(t);
  const file = path.join(dir, 'RESIDENT.md');
  fs.writeFileSync(file, '# 偏好\n\n- 中文回复\n- 只改任务目录\n');
  setEnv(t, { PI_RESIDENT_MEMORY_FILE: file, PI_RESIDENT_MEMORY_OFF: undefined, PI_RESIDENT_MEMORY_BUDGET: undefined });

  const hook = hooks.get('before_agent_start');
  const first = { systemPromptOptions: { sections: { resident_memory: '上一轮残留的内容', keep_me: 'x' } } };
  await hook(first);
  assert.match(first.systemPromptOptions.sections.resident_memory, /^<resident-memory>/);
  assert.match(first.systemPromptOptions.sections.resident_memory, /中文回复/);
  assert.equal(first.systemPromptOptions.sections.keep_me, 'x', 'other sections must be left alone');

  // A disabled switch must clear last turn's section instead of leaving it behind.
  process.env.PI_RESIDENT_MEMORY_OFF = '1';
  const disabled = { systemPromptOptions: { sections: { resident_memory: '<resident-memory>stale</resident-memory>' } } };
  await hook(disabled);
  assert.equal(disabled.systemPromptOptions.sections.resident_memory, undefined);

  // A deleted file must clear it too.
  process.env.PI_RESIDENT_MEMORY_OFF = '0';
  fs.rmSync(file);
  const deleted = { systemPromptOptions: { sections: { resident_memory: '<resident-memory>stale</resident-memory>' } } };
  await hook(deleted);
  assert.equal(deleted.systemPromptOptions.sections.resident_memory, undefined);

  // The command reports statistics only: no memory body in the notification.
  fs.writeFileSync(file, '# 偏好\n\n- 中文回复\n');
  const notices = [];
  await command.handler('', { ui: { notify: (message, level) => notices.push({ message, level }) } });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].level, 'info');
  assert.match(notices[0].message, /预算/);
  assert.match(notices[0].message, /未截断/);
  assert.doesNotMatch(notices[0].message, /中文回复/, 'the status command must not echo the memory body');
});

test('清洗：去 HTML 注释与 frontmatter，保留正文', () => {
  const cleaned = core.cleanContent(
    '---\ntitle: 常驻记忆\nupdated: 2026-11-20\n---\n\n# 偏好\n\n<!-- 内部备注\n跨行的注释 -->\n- 中文回复\n',
  );
  assert.equal(cleaned, '# 偏好\n\n\n- 中文回复');

  // 注释清空后只剩空白：调用方按“空记忆”处理。
  assert.equal(core.cleanContent('<!-- 只有注释 -->\n\n'), '');

  // 非开头的 --- 是正文（分隔线），不能被当 frontmatter 吃掉。
  assert.equal(core.cleanContent('正文\n\n---\n\n后半段'), '正文\n\n---\n\n后半段');

  // CRLF 与缺尾随换行的 frontmatter 同样处理。
  assert.equal(core.cleanContent('---\r\ntitle: x\r\n---\r\n正文'), '正文');

  // 空输入不抛错。
  assert.equal(core.cleanContent(''), '');
});

test('截断：只切整行、标注省略行数、总长不超预算', () => {
  const lines = Array.from({ length: 40 }, (_, index) => 'line ' + index);
  const content = lines.join('\n');

  // 预算够：原样返回，不标注。
  const kept = core.truncateByLine(content, content.length);
  assert.deepEqual(kept, { text: content, truncated: false, omittedLines: 0 });

  const cut = core.truncateByLine(content, 120);
  assert.equal(cut.truncated, true);
  assert.ok(cut.omittedLines > 0);
  assert.ok(cut.text.length <= 120, 'the annotated text must fit the budget: ' + cut.text.length);
  assert.match(cut.text, new RegExp('<!-- ' + cut.omittedLines + ' 行因预算被省略 -->$'));
  // Every kept line is complete: the prefix must end on a line boundary.
  const body = cut.text.slice(0, cut.text.lastIndexOf('\n\n<!--'));
  for (const line of body.split('\n')) assert.match(line, /^line \d+$/);
  assert.equal(body.split('\n').length + cut.omittedLines, 40);

  // A single line longer than the budget cannot be split; only the marker survives.
  const long = core.truncateByLine('x'.repeat(500), 60);
  assert.equal(long.truncated, true);
  assert.equal(long.omittedLines, 1);
  assert.ok(long.text.length <= 60);
  assert.doesNotMatch(long.text, /x{10}/, 'a half line must never be emitted');

  // Zero budget: nothing is injected, but the state says truncated.
  assert.deepEqual(core.truncateByLine('a\nb', 0), { text: '', truncated: true, omittedLines: 2 });

  // The section keeps the frame overhead inside the total budget.
  const section = core.buildSection(content, 200);
  assert.ok(section.section.length <= 200, 'section length ' + section.section.length);
  assert.match(section.section, /^<resident-memory>/);
  assert.match(section.section, /<\/resident-memory>$/);

  // Budget parsing: default, override, and an explicit error instead of a silent fallback.
  assert.equal(core.budgetFromEnv({}), 6000);
  assert.equal(core.budgetFromEnv({ PI_RESIDENT_MEMORY_BUDGET: '500' }), 500);
  assert.throws(() => core.budgetFromEnv({ PI_RESIDENT_MEMORY_BUDGET: '5k' }), /PI_RESIDENT_MEMORY_BUDGET/);
  assert.throws(() => core.budgetFromEnv({ PI_RESIDENT_MEMORY_BUDGET: '0' }), /PI_RESIDENT_MEMORY_BUDGET/);
});

test('IO 错误：ENOENT 算空，其它错误带路径显式抛错', async (t) => {
  const dir = tempDir(t);

  assert.equal(await core.readMemoryFile(path.join(dir, 'missing.md')), undefined);

  // A directory is a read error that is NOT "no memory": it must not be swallowed.
  await assert.rejects(
    () => core.readMemoryFile(dir),
    (error) => {
      assert.match(error.message, /resident memory: 读取失败/);
      assert.ok(error.message.includes(dir), 'the failing path must be in the message');
      return true;
    },
  );

  // Same through the file override the extension resolves: a typo directory fails loudly.
  setEnv(t, { PI_RESIDENT_MEMORY_FILE: dir });
  assert.equal(core.memoryPath('/agent', process.env), dir);
  await assert.rejects(() => core.readMemoryFile(core.memoryPath('/agent', process.env)), /读取失败/);

  // The default path stays relative to the agent dir handed in by the caller.
  assert.equal(core.memoryPath('/home/x/.pi/agent', {}), '/home/x/.pi/agent/memory/RESIDENT.md');
});
