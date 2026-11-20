// 常驻记忆：每轮把 memory/RESIDENT.md（清洗 + 行边界截断后）注入 system prompt。
//
// 与改造前相比多了四件事：
//   1. 每轮先删掉旧 section —— 关闭开关、删文件、换文件、文件变短之后，
//      上一轮的内容不许以残留状态继续注入；
//   2. 清洗 HTML 注释与 frontmatter（见 resident-memory-core.ts）；
//   3. 截断只切整行，并在末尾标注省略了多少行；
//   4. /resident-memory 只报统计（路径、预算、字符数、是否截断），不把内容打回会话。
//
// 环境变量：PI_RESIDENT_MEMORY_OFF=1 跳过注入；PI_RESIDENT_MEMORY_FILE 换文件；
// PI_RESIDENT_MEMORY_BUDGET 换预算（默认 6000 字符）。

import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  buildSection,
  budgetFromEnv,
  charCount,
  cleanContent,
  isDisabled,
  memoryPath,
  readMemoryFile,
} from "./resident-memory-core.ts";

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
  const { text, truncated, omittedLines, memoryBudget } = buildSection(cleaned, budget);
  const lines = [
    "文件：" + file,
    "预算：" + budget + " 字符（frame 占 " + (budget - memoryBudget) + "，正文可用 " + memoryBudget + "）",
    "原文：" + charCount(raw) + " 字符，清洗后 " + charCount(cleaned) + " 字符",
    "注入正文：" + charCount(text) + " 字符",
    truncated ? "已截断：省略 " + omittedLines + " 行" : "未截断",
  ];
  return lines.join("\n");
}

export default function residentMemory(pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event) => {
    const options = event.systemPromptOptions as { sections?: Record<string, string> } | undefined;
    const sections = options && options.sections;
    if (!sections) return;
    // 先删旧值：任何一个 exit 分支（禁用、无文件、空文件）之后都不该留下上一轮的内容。
    delete sections.resident_memory;

    if (isDisabled()) return;
    const file = memoryPath(getAgentDir());
    const raw = await readMemoryFile(file);
    if (raw === undefined) return;
    const cleaned = cleanContent(raw);
    if (cleaned === "") return;

    const { section } = buildSection(cleaned, budgetFromEnv());
    sections.resident_memory = section;
  });

  pi.registerCommand("resident-memory", {
    description: "常驻记忆注入状态（只报统计，不打印内容）",
    handler: async (_args, ctx) => {
      try {
        ctx.ui.notify(await statistics(), "info");
      } catch (error) {
        ctx.ui.notify("resident-memory: " + (error instanceof Error ? error.message : String(error)), "error");
      }
    },
  });
}
