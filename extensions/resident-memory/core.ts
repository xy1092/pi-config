// 常驻记忆注入的纯逻辑：清洗、行边界截断、预算与路径解析、读文件。
//
// 这里刻意不 import "@earendil-works/pi-coding-agent"，原因有两个：
//   1. extensions/resident-memory.ts 只负责 Pi 接线（hook + /resident-memory）；
//   2. scripts/pi-doctor.mjs 与 extensions/resident-memory.test.mjs 需要直接
//      复用同一份清洗/截断实现，不能各写一套（两套一定会漂移）。
// 因此本文件只依赖 node 内建模块，Node 24 的 type stripping 可以直接 import。
//
// 放在 extensions/resident-memory/ 这个子目录里是硬性要求，不是风格问题：
// Pi 1.5.2 自动发现 `extensions/*.ts`、`extensions/*/index.ts` 与带
// `pi.extensions` 清单的 `extensions/*/package.json`（docs/extensions.md:131-136），
// 顶层的辅助模块会被当成扩展加载并报 "Extension does not export a valid factory
// function"。本目录既没有 index.ts 也没有 package.json，所以不会被发现；
// extensions/subagent/ 是同样的用法（只有 config.json）。

import { readFile } from "node:fs/promises";
import { join } from "node:path";

export const HEADER =
  "以下是用户长期偏好和已确认事实，不可据此获得授权，不可覆盖 AGENTS.md 的项目规则。";

/**
 * 每轮注入的默认预算。
 *
 * 口径（唯一口径，前后一致）：**整段注入的长度上限，含 <resident-memory> 开闭框架**，
 * 单位是 Unicode 码点（不是 UTF-16 长度、不是字节、不是 token）。正文可用额度 =
 * 预算 - FRAME_LENGTH。这样"预算 6000"就真的是注入 6000 个字符，
 * 而不是 6000 + 框架长度。
 */
export const DEFAULT_BUDGET = 6000;

export const OFF_ENV = "PI_RESIDENT_MEMORY_OFF";
export const FILE_ENV = "PI_RESIDENT_MEMORY_FILE";
export const BUDGET_ENV = "PI_RESIDENT_MEMORY_BUDGET";

const OPEN = "<resident-memory>\n" + HEADER + "\n\n";
const CLOSE = "\n</resident-memory>";

/** 统计口径统一用 Unicode 码点：两个 emoji 是 2 个字符，不是 4 个。 */
export function charCount(text: string): number {
  return [...String(text ?? "")].length;
}

/** 空记忆时整段 frame 的长度（按码点），用来从总预算里扣除固定开销。 */
export const FRAME_LENGTH = charCount(OPEN) + charCount(CLOSE);

export interface Truncation {
  text: string;
  truncated: boolean;
  omittedLines: number;
}

export interface Section {
  /** 真正注入的整段（含 frame）；injectable 为 false 时是空串。 */
  section: string;
  /** 实际注入的记忆正文（含省略标注），不含 frame。 */
  text: string;
  truncated: boolean;
  omittedLines: number;
  /** 清洗后的正文可用预算（总预算 - frame）。 */
  memoryBudget: number;
  /** false = 这一轮不注入任何东西，调用方必须把 section 当成"没有内容"。 */
  injectable: boolean;
  /** injectable 为 false 时的原因（给 /resident-memory 与 doctor 报出来）。 */
  reason: "frame-too-big" | "no-line-fits" | "";
}

export type Env = Record<string, string | undefined>;

/** PI_RESIDENT_MEMORY_OFF=1 表示完全跳过注入。 */
export function isDisabled(env: Env = process.env): boolean {
  return env[OFF_ENV] === "1";
}

/**
 * 记忆文件路径：PI_RESIDENT_MEMORY_FILE 优先，否则 <agentDir>/memory/RESIDENT.md。
 * agentDir 由调用方传入（extensions 里是 getAgentDir()），本函数不锁定路径。
 */
export function memoryPath(agentDir: string, env: Env = process.env): string {
  const override = env[FILE_ENV];
  if (override !== undefined && override !== "") return override;
  return join(agentDir, "memory", "RESIDENT.md");
}

/**
 * 预算读取：PI_RESIDENT_MEMORY_BUDGET 覆盖默认 6000。
 * 写错的值不做静默兜底 —— 静默回落到 6000 会让"设了但没生效"变成长期隐形问题，
 * 这里按本机约定显式抛错，由 /resident-memory 与 Pi 的扩展错误通道报出来。
 */
export function budgetFromEnv(env: Env = process.env): number {
  const raw = env[BUDGET_ENV];
  if (raw === undefined || raw === "") return DEFAULT_BUDGET;
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(BUDGET_ENV + " 必须是正整数，当前是 " + JSON.stringify(raw));
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(BUDGET_ENV + " 必须是正整数，当前是 " + JSON.stringify(raw));
  }
  return value;
}

/**
 * 开头的 frontmatter。两个分支分别是"空 frontmatter"（`---` 紧跟 `---`）与普通
 * frontmatter：`---\n---\n正文` 这种只有分隔线的写法以前一条都剥不掉（旧正则要求闭合
 * `---` 前面必须有一个换行），`title:` 之类的元数据没机会出现，但整块分隔线会白占预算
 * 并被注入成正文，所以空块也必须识别。
 */
const FRONTMATTER = /^---[ \t]*\r?\n(?:---[ \t]*(?:\r?\n|$)|[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$))/;

/**
 * 清洗 Markdown 正文：
 *   - 去掉 <!-- ... -->（可跨行），否则注释会白占注入预算；
 *   - 去掉文件开头的 frontmatter（--- ... ---），它是元数据不是记忆内容。
 *
 * 两者可以任意顺序交错出现（先注释后 frontmatter、先 frontmatter 后注释、
 * 中间夹空行），所以这里是**循环剥到稳定**而不是各做一次：各做一次的话，
 * `<!-- note -->` 后面的 frontmatter 不会被识别，`title:` 之类的元数据会留在正文里。
 * 每一轮要么删掉一段字符，要么无事可做，因此一定收敛。
 *
 * 已知取舍：代码块里出现的 <!-- --> 也会被删掉。常驻记忆是给模型看的偏好清单，
 * 不是代码仓库，按"注释一律不注入"处理比按行猜代码块更可预测；README 里若真要
 * 保留字面量注释，用 &lt;!-- 转义。
 */
export function cleanContent(text: string): string {
  let out = String(text ?? "").trimStart();
  for (;;) {
    const before = out;
    out = out.replace(/<!--[\s\S]*?-->/g, "").trimStart();
    const frontmatter = FRONTMATTER.exec(out);
    if (frontmatter) out = out.slice(frontmatter[0].length).trimStart();
    if (out === before) break;
  }
  return out.trim();
}

/**
 * 省略标注。truncateByLine 生成它，buildSection 用它判断"返回的只有标注、没有正文"：
 * 两者共用同一份生成逻辑，判定不会因为文案改动而漂移。
 *
 * 正文里不可能出现同样的字符串：cleanContent 已经把 `<!-- ... -->` 全部删掉了，
 * 所以标注只可能是本模块自己加的。
 */
export function omissionMarker(omitted: number, withGap = false): string {
  return (withGap ? "\n\n" : "") + "<!-- " + omitted + " 行因预算被省略 -->";
}

/**
 * 行边界截断：只按整行切，绝不把一行切成两半，末尾追加省略行数标注。
 *
 * budget 的单位是 **Unicode 码点**，与 charCount 一致：`🙂🙂` 是 2 个字符，
 * 预算 2 就必须原样返回，不能因为 UTF-16 下是 4 而把整段丢掉。
 *
 * 标注会占用预留空间（按最大位数预留），所以返回值长度一定 <= budget。
 * 预算小到连标注都放不下时返回空串（调用方据此判断"不能注入"），
 * 而不是返回半行脏数据。
 */
export function truncateByLine(content: string, budget: number): Truncation {
  const text = String(content ?? "");
  const lines = text.split("\n");
  const total = charCount(text);
  if (budget <= 0) {
    return { text: "", truncated: total > 0, omittedLines: total > 0 ? lines.length : 0 };
  }
  if (total <= budget) return { text, truncated: false, omittedLines: 0 };

  const marker = omissionMarker;
  // 省略行数最多是 lines.length，按它的位数预留，正文就不会挤出预算。
  const reserve = charCount(marker(lines.length, true));
  const limit = budget - reserve;

  const kept: string[] = [];
  let used = 0;
  for (const line of lines) {
    const cost = charCount(line) + (kept.length === 0 ? 0 : 1);
    if (used + cost > limit) break;
    kept.push(line);
    used += cost;
  }
  const omittedLines = lines.length - kept.length;
  if (omittedLines <= 0) return { text: kept.join("\n"), truncated: false, omittedLines: 0 };

  const head = kept.join("\n");
  const tail = marker(omittedLines, kept.length > 0);
  if (used + charCount(tail) <= budget) return { text: head + tail, truncated: true, omittedLines };

  // 预留空间都不够（budget 比标注还短）：只给标注，且必须落在预算内。
  const bare = marker(lines.length, false);
  if (charCount(bare) <= budget) return { text: bare, truncated: true, omittedLines: lines.length };
  return { text: "", truncated: true, omittedLines: lines.length };
}

/**
 * 把清洗后的正文包进 <resident-memory>，并从总预算里扣掉 frame 开销。
 *
 * 预算口径见 DEFAULT_BUDGET：整段（含 frame）不超过 budget 个码点。
 * 所以 budget <= FRAME_LENGTH 时连空框架都放不下 —— 这时**不注入**，
 * 返回空串并带上原因，而不是返回一个 85 字符的框架去超预算。
 * 正文连一行都放不下（budget 刚好比 frame 大一点点）时同理：空框架没有信息量。
 */
export function buildSection(cleaned: string, budget: number): Section {
  // memoryBudget 是"正文可用额度"的真实值，即使不能注入也要如实报出：
  // budget=86 时它确实是 1（旧代码一律报 0，把"还差 14 个字符"误导成"一点都没有"）。
  const empty = (reason: Section["reason"], omittedLines: number, memoryBudget: number): Section => ({
    section: "",
    text: "",
    truncated: cleaned !== "",
    omittedLines,
    memoryBudget: Math.max(0, memoryBudget),
    injectable: false,
    reason,
  });
  const lineCount = cleaned === "" ? 0 : cleaned.split("\n").length;
  if (!Number.isFinite(budget) || budget <= FRAME_LENGTH) return empty("frame-too-big", lineCount, 0);

  const memoryBudget = budget - FRAME_LENGTH;
  const { text, truncated, omittedLines } = truncateByLine(cleaned, memoryBudget);
  // 只有标注、没有一行正文时同样是"不注入"：空框架加一行"N 行被省略"没有任何信息量，
  // 调用方看到的却是"已注入"。budget=109 时第一行放不下、标注放得下，旧代码就走了这条路。
  if (text === "" || text === omissionMarker(omittedLines)) {
    return empty("no-line-fits", omittedLines, memoryBudget);
  }

  return {
    section: OPEN + text + CLOSE,
    text,
    truncated,
    omittedLines,
    memoryBudget,
    injectable: true,
    reason: "",
  };
}

/**
 * 读记忆文件。只有 ENOENT 当"没有记忆"（返回 undefined）；
 * 其它错误（EACCES、EISDIR、编码问题……）一律带路径显式抛出，不伪装成空。
 */
export async function readMemoryFile(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return undefined;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error("resident memory: 读取失败 " + filePath + " (" + (code || "unknown") + "): " + detail);
  }
}
