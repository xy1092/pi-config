// 常驻记忆的单测：注册 / 清洗 / 截断 / 预算边界 / IO 错误。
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
// 纯逻辑必须在 extensions/resident-memory/core.ts（无 index.ts 的子目录）：
// 放在 extensions 顶层会被 Pi 当扩展加载并报 "does not export a valid factory function"。
const CORE_REL = path.join('resident-memory', 'core.ts');
const CORE = path.join(EXT, CORE_REL);

const core = await import(pathToFileURL(CORE).href);

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resident-memory-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Copy the real extension (plus its core module) next to a stub of the Pi package. */
async function loadExtension(t) {
  const dir = tempDir(t);
  fs.copyFileSync(path.join(EXT, 'resident-memory.ts'), path.join(dir, 'resident-memory.ts'));
  fs.mkdirSync(path.join(dir, 'resident-memory'), { recursive: true });
  fs.copyFileSync(CORE, path.join(dir, CORE_REL));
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
  assert.match(notices[0].message, /整段口径/);
  assert.match(notices[0].message, /未截断/);
  assert.doesNotMatch(notices[0].message, /中文回复/, 'the status command must not echo the memory body');
});

test('预算边界：budget=1 与 budget=3 都不注入，也不生成空框架', async (t) => {
  const mod = await loadExtension(t);
  const hooks = new Map();
  mod.default({ on: (name, handler) => hooks.set(name, handler), registerCommand: () => {} });
  const hook = hooks.get('before_agent_start');

  const dir = tempDir(t);
  const file = path.join(dir, 'RESIDENT.md');
  fs.writeFileSync(file, '- 中文回复\n');
  setEnv(t, { PI_RESIDENT_MEMORY_FILE: file, PI_RESIDENT_MEMORY_OFF: undefined });

  // The frame alone is FRAME_LENGTH code points; a budget below it can never be honoured.
  assert.ok(core.FRAME_LENGTH > 1);
  for (const budget of [1, 3, core.FRAME_LENGTH]) {
    process.env.PI_RESIDENT_MEMORY_BUDGET = String(budget);
    const event = { systemPromptOptions: { sections: { resident_memory: '<resident-memory>stale</resident-memory>' } } };
    await hook(event);
    assert.equal(event.systemPromptOptions.sections.resident_memory, undefined,
      'budget ' + budget + ' must inject nothing at all, not an empty frame');
  }

  // One code point of body budget above the frame: a single short line still gets in.
  process.env.PI_RESIDENT_MEMORY_BUDGET = String(core.FRAME_LENGTH + 2);
  const tiny = { systemPromptOptions: { sections: {} } };
  await hook(tiny);
  const section = tiny.systemPromptOptions.sections.resident_memory;
  if (section !== undefined) {
    assert.ok([...section].length <= core.FRAME_LENGTH + 2, 'the whole section must fit the budget');
    assert.match(section, /^<resident-memory>/);
  }
});

test('清洗：注释与 frontmatter 任意顺序交错出现都剥干净', () => {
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

  // 以 HTML 注释开头、下一行才是 frontmatter：只剥一次会把 title: 留在正文里。
  // 这是 F3 的负例：旧实现（注释、frontmatter 各剥一次、顺序固定）返回
  // '---\ntitle: x\n---\n正文' 而不是 '正文'。
  assert.equal(core.cleanContent('<!-- 说明 -->\n---\ntitle: x\n---\n正文'), '正文');
  assert.doesNotMatch(core.cleanContent('<!-- 说明 -->\n---\ntitle: x\n---\n正文'), /title:/);

  // 交错三轮：注释 → frontmatter → 注释 → frontmatter → 正文。
  assert.equal(
    core.cleanContent('<!-- a -->\n---\ntitle: x\n---\n<!-- b -->\n---\ntitle: y\n---\n\n正文\n'),
    '正文',
  );

  // 同一行里注释在 frontmatter 之前、且注释在 frontmatter 之后。
  assert.equal(core.cleanContent('<!-- a -->---\ntitle: x\n---\n正文'), '正文');
  assert.equal(core.cleanContent('---\ntitle: x\n---\n<!-- b -->\n正文'), '正文');

  // 空 frontmatter（只有两条分隔线）也必须剥掉：独立输入 "---\n---\n正文" 时
  // 旧正则要求闭合 --- 前面必须有一个换行，于是一整个空块成了注入正文。
  assert.equal(core.cleanContent('---\n---\n正文'), '正文');
  assert.equal(core.cleanContent('---\r\n---\r\n正文'), '正文');
  assert.equal(core.cleanContent('---\n---'), '');
  assert.equal(core.cleanContent('---   \n---   \n正文'), '正文', '分隔线的尾随空格不影响识别');
  // 缩进的 --- 不是 frontmatter 的闭合行（YAML 要求顶格），保持原样。
  assert.equal(core.cleanContent('---\n  ---\n正文'), '---\n  ---\n正文');
  // 空 frontmatter 与注释交错：剥完 frontmatter 后下一轮还要继续剥注释 → 循环到稳定。
  assert.equal(core.cleanContent('<!-- a -->\n---\n---\n<!-- b -->\n正文'), '正文');
  // 对照：单独的 --- 不是 frontmatter 而是分隔线，必须原样留在正文里。
  assert.equal(core.cleanContent('---\n\n正文'), '---\n\n正文');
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
  assert.ok(core.charCount(cut.text) <= 120, 'the annotated text must fit the budget: ' + core.charCount(cut.text));
  assert.match(cut.text, new RegExp('<!-- ' + cut.omittedLines + ' 行因预算被省略 -->$'));
  // Every kept line is complete: the prefix must end on a line boundary.
  const body = cut.text.slice(0, cut.text.lastIndexOf('\n\n<!--'));
  for (const line of body.split('\n')) assert.match(line, /^line \d+$/);
  assert.equal(body.split('\n').length + cut.omittedLines, 40);

  // A single line longer than the budget cannot be split; only the marker survives.
  const long = core.truncateByLine('x'.repeat(500), 60);
  assert.equal(long.truncated, true);
  assert.equal(long.omittedLines, 1);
  assert.ok(core.charCount(long.text) <= 60);
  assert.doesNotMatch(long.text, /x{10}/, 'a half line must never be emitted');

  // Zero budget: nothing is injected, but the state says truncated.
  assert.deepEqual(core.truncateByLine('a\nb', 0), { text: '', truncated: true, omittedLines: 2 });

  // The section keeps the frame overhead inside the total budget.
  const section = core.buildSection(content, 200);
  assert.equal(section.injectable, true);
  assert.ok(core.charCount(section.section) <= 200, 'section length ' + core.charCount(section.section));
  assert.match(section.section, /^<resident-memory>/);
  assert.match(section.section, /<\/resident-memory>$/);

  // Budget parsing: default, override, and an explicit error instead of a silent fallback.
  assert.equal(core.budgetFromEnv({}), 6000);
  assert.equal(core.budgetFromEnv({ PI_RESIDENT_MEMORY_BUDGET: '500' }), 500);
  assert.throws(() => core.budgetFromEnv({ PI_RESIDENT_MEMORY_BUDGET: '5k' }), /PI_RESIDENT_MEMORY_BUDGET/);
  assert.throws(() => core.budgetFromEnv({ PI_RESIDENT_MEMORY_BUDGET: '0' }), /PI_RESIDENT_MEMORY_BUDGET/);
});

test('预算按码点算：两个 emoji + 换行是 3 个字符', () => {
  // F2 negative case: UTF-16 长度把 '🙂🙂' 算成 4，预算 3 会整段丢弃；
  // 按码点算它是 2 个字符，必须原样保留。
  assert.equal(core.charCount('🙂🙂'), 2);
  assert.equal(core.charCount('🙂🙂\n'), 3);
  assert.equal(core.charCount('中文'), 2);

  assert.deepEqual(core.truncateByLine('🙂🙂', 2), { text: '🙂🙂', truncated: false, omittedLines: 0 });
  assert.deepEqual(core.truncateByLine('🙂🙂\n', 3), { text: '🙂🙂\n', truncated: false, omittedLines: 0 });

  // Budget 3 with content of 3 code points but 6 UTF-16 units must not be dropped.
  assert.deepEqual(core.truncateByLine('🙂🙂🙂', 3), { text: '🙂🙂🙂', truncated: false, omittedLines: 0 });
  const exact = core.truncateByLine('🙂🙂🙂\n', 4);
  assert.notEqual(exact.text, '', 'four code points must fit a four-code-point budget');
  assert.ok(core.charCount(exact.text) <= 4);

  // Truncation counts code points, never half a surrogate pair.
  const mixed = core.truncateByLine('🙂🙂🙂🙂🙂🙂🙂🙂\nabcdefgh', 24);
  assert.ok(core.charCount(mixed.text) <= 24);
  assert.doesNotMatch(mixed.text, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/, 'no lone high surrogate');
  assert.doesNotMatch(mixed.text, /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, 'no lone low surrogate');

  // The frame plus a couple of emoji: the total injected section is what the budget covers.
  const budget = core.FRAME_LENGTH + 2;
  const section = core.buildSection('🙂🙂', budget);
  assert.equal(section.injectable, true);
  assert.ok(core.charCount(section.section) <= budget, 'section ' + core.charCount(section.section) + ' > ' + budget);
  assert.match(section.section, /🙂🙂/);

  // Budget below the frame: refuse to inject instead of emitting an over-budget frame.
  for (const small of [1, 3, core.FRAME_LENGTH]) {
    const refused = core.buildSection('🙂🙂', small);
    assert.equal(refused.injectable, false);
    assert.equal(refused.section, '', 'budget ' + small + ' must not produce a frame');
    assert.equal(refused.memoryBudget, 0);
    assert.equal(refused.reason, 'frame-too-big');
  }

  // A budget that fits the frame but not one line is also an explicit "no injection".
  const noLine = core.buildSection('一行很长的记忆正文', core.FRAME_LENGTH + 1);
  assert.equal(noLine.injectable, false);
  assert.equal(noLine.section, '');
  // 正文额度要如实报出：budget = frame + 1 时剩余 1 个码点，不是 0。
  assert.equal(noLine.memoryBudget, 1);
  assert.equal(noLine.reason, 'no-line-fits');
});

test('预算只放得下省略标注时不注入：budget=109 不写只有标注的 section', () => {
  // 复现：FRAME_LENGTH=85，budget=109 → 正文额度 24 码点。200 字的单行放不下，
  // 但 15 码点的「<!-- 1 行因预算被省略 -->」放得下，旧 buildSection 于是返回
  // injectable:true + 只有标注的 section（注入了一段什么信息都没有的框架）。
  const long = '长'.repeat(200);
  const budget = core.FRAME_LENGTH + 24;
  assert.equal(core.charCount(core.omissionMarker(1)), 18, '标记长度变了就要重算这个用例的预算');

  // 先确认截断层的行为没变：标注本身确实放得下（不然这个用例会退化成"空串"那条路）。
  assert.equal(core.truncateByLine(long, 24).text, core.omissionMarker(1));

  const built = core.buildSection(long, budget);
  assert.equal(built.injectable, false, 'only the omission marker is not an injection');
  assert.equal(built.reason, 'no-line-fits');
  assert.equal(built.section, '', 'no frame-only section may be produced');
  assert.equal(built.text, '');
  assert.equal(built.omittedLines, 1);
  assert.equal(built.memoryBudget, 24, 'the body budget is still reported honestly');
  assert.ok(core.charCount(built.section) <= budget);

  // 对照 1：预算够放下第一行时照常注入。
  const fits = core.buildSection('一行短记忆\n' + '长'.repeat(200), 200);
  assert.equal(fits.injectable, true);
  assert.match(fits.section, /一行短记忆/);

  // 对照 2：多行时同样不会只剩标注——第一行进得去就连第一行一起注入。
  const multi = core.buildSection(['短行一', '长'.repeat(300), '短行三'].join('\n'), budget);
  assert.equal(multi.injectable, true);
  assert.match(multi.section, /短行一/);
  assert.ok(core.charCount(multi.section) <= budget);
});

test('budget=86 配两个 emoji：剩余正文额度报 1 个码点，不是 0', () => {
  // FRAME_LENGTH=85，budget=86 → 正文额度 1。两个 emoji 是 2 码点，整行放不下（不切半行），
  // 所以不注入；但「剩余 1 码点」必须如实报出，旧实现的 empty() 把 memoryBudget 写死为 0。
  assert.equal(core.FRAME_LENGTH, 85, 'budget 86 这个用例绑定在 frame 85 上');
  const built = core.buildSection('🙂🙂', 86);
  assert.equal(built.injectable, false);
  assert.equal(built.reason, 'no-line-fits');
  assert.equal(built.memoryBudget, 1);
  assert.equal(built.section, '');
  assert.equal(built.omittedLines, 1);

  // 同一个 budget 下单 emoji（1 码点）放得下，说明差的就是那 1 个码点而不是整段被 discard。
  const one = core.buildSection('🙂', 86);
  assert.equal(one.injectable, true);
  assert.equal(one.memoryBudget, 1);
  assert.equal(core.charCount(one.section), 86);

  // frame-too-big 时额度确实是 0（没有正文额度可报）。
  const below = core.buildSection('🙂🙂', core.FRAME_LENGTH);
  assert.equal(below.memoryBudget, 0);
  assert.equal(below.reason, 'frame-too-big');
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
