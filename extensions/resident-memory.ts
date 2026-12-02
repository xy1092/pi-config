// 常驻记忆：每轮把 memory/RESIDENT.md（清洗 + 行边界截断后）注入 system prompt。
//
// 与改造前相比多了四件事：
//   1. 每轮先删掉旧 section —— 关闭开关、删文件、换文件、文件变短之后，
//      上一轮的内容不许以残留状态继续注入；
//   2. 清洗 HTML 注释与 frontmatter（见 resident-memory/core.ts，循环剥到稳定）；
//   3. 截断只切整行，并在末尾标注省略了多少行；
//   4. /resident-memory 只报统计（路径、预算、字符数、是否截断），不把内容打回会话；
//      要核对模型实际看到的那段文本时用 /resident-memory --show。
//   5. 读取报错与截断不再静默：before_agent_start 里分别用 error / warning 通知，
//      否则"记忆没注入"和"注入被截掉一半"都和正常状态长得一样。
//
// 环境变量：PI_RESIDENT_MEMORY_OFF=1 跳过注入；PI_RESIDENT_MEMORY_FILE 换文件；
// PI_RESIDENT_MEMORY_BUDGET 换预算（默认 6000 个码点，含 <resident-memory> 框架）。
//
// 纯逻辑放在 resident-memory/core.ts 这个**没有 index.ts 的子目录**里：
// Pi 只自动发现 extensions/*.ts 与 extensions/*/index.ts，顶层多一个辅助模块
// 会被当成扩展加载并报 "Extension does not export a valid factory function"。

import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  FRAME_LENGTH,
  buildSection,
  budgetFromEnv,
  charCount,
  cleanContent,
  isDisabled,
  memoryPath,
  readMemoryFile,
} from "./resident-memory/core.ts";

async function statistics(): Promise<string> {
  if (isDisabled()) return "已禁用：" + "PI_RESIDENT_MEMORY_OFF=1，本轮不注入";
  const budget = budgetFromEnv();
  const file = memoryPath(getAgentDir());
  const raw = await readMemoryFile(file);
  if (raw === undefined) return "没有记忆文件：" + file + "（不注入）";
  const cleaned = cleanContent(raw);
  if (cleaned === "") {
    return "记忆文件清洗后为空：" + file + "（原文 " + charCount(raw) + " 字符，只有注释/frontmatter 或纯空白）";
  }
  const { text, truncated, omittedLines, memoryBudget, injectable, reason } = buildSection(cleaned, budget);
  const lines = [
    "文件：" + file,
    "预算：" + budget + " 字符（整段口径，含 frame " + FRAME_LENGTH + "；正文可用 " + memoryBudget + "）",
    "原文：" + charCount(raw) + " 字符，清洗后 " + charCount(cleaned) + " 字符",
  ];
  if (!injectable) {
    lines.push("本轮不注入：" + (reason === "frame-too-big"
      ? "预算 " + budget + " <= frame 长度 " + FRAME_LENGTH + "，连空框架都放不下"
      : "预算只剩 " + memoryBudget + " 字符，连一行正文都放不下"));
    lines.push("被省略的行：" + omittedLines);
    return lines.join("\n");
  }
  lines.push("注入正文：" + charCount(text) + " 字符");
  lines.push(truncated ? "已截断：省略 " + omittedLines + " 行" : "未截断");
  return lines.join("\n");
}

export default function residentMemory(pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event, ctx) => {
    const options = event.systemPromptOptions as { sections?: Record<string, string> } | undefined;
    const sections = options && options.sections;
    if (!sections) return;
    // 先删旧值：任何一个 exit 分支（禁用、无文件、空文件、预算放不下）之后都不该留下上一轮的内容。
    delete sections.resident_memory;

    if (isDisabled()) return;
    try {
      const budget = budgetFromEnv();
      const file = memoryPath(getAgentDir());
      const raw = await readMemoryFile(file);
      if (raw === undefined) return;
      const cleaned = cleanContent(raw);
      if (cleaned === "") return;

      const built = buildSection(cleaned, budget);
      // 预算连框架都放不下、或连一行正文都放不下：明确不注入（section 已在上方删掉）。
      if (!built.injectable) return;
      sections.resident_memory = built.section;
      // 截断意味着模型只看到一部分偏好：用 warning 说出来，别让它看起来和未截断一样。
      if (built.truncated) {
        ctx?.ui?.notify?.(
          "resident memory 已截断：省略 " + built.omittedLines + " 行（预算 " + budget
            + " 字符）；/resident-memory --show 查看实际注入文本",
          "warning",
        );
      }
    } catch (error) {
      // 读取失败、预算环境变量写错：本轮不注入，并且必须让用户看见（error 而不是静默）。
      ctx?.ui?.notify?.(
        "resident memory 本轮不注入：" + (error instanceof Error ? error.message : String(error)),
        "error",
      );
    }
  });

  pi.registerCommand("resident-memory", {
    description: "常驻记忆注入状态（默认只报统计；--show 打印实际注入文本）",
    handler: async (args, ctx) => {
      try {
        if (/--show\b/.test(String(args ?? ""))) {
          ctx.ui.notify(await injectedText(), "info");
          return;
        }
        ctx.ui.notify(await statistics(), "info");
      } catch (error) {
        ctx.ui.notify("resident-memory: " + (error instanceof Error ? error.message : String(error)), "error");
      }
    },
  });
}

/** `/resident-memory --show`：打印这一轮真正会进 system prompt 的整段文本。 */
async function injectedText(): Promise<string> {
  if (isDisabled()) return "已禁用：PI_RESIDENT_MEMORY_OFF=1，本轮不注入";
  const budget = budgetFromEnv();
  const file = memoryPath(getAgentDir());
  const raw = await readMemoryFile(file);
  if (raw === undefined) return "没有记忆文件：" + file + "（不注入）";
  const cleaned = cleanContent(raw);
  if (cleaned === "") return "记忆文件清洗后为空：" + file + "（不注入）";
  const built = buildSection(cleaned, budget);
  if (!built.injectable) {
    return "本轮不注入（" + built.reason + "，预算 " + budget + " 字符，正文可用 " + built.memoryBudget
      + "）：" + file;
  }
  return built.section + "\n\n—— 以上为实际注入文本（" + charCount(built.section) + "/" + budget + " 字符"
    + (built.truncated ? "，省略 " + built.omittedLines + " 行" : "，未截断") + "）";
}
