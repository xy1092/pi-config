/**
 * Memory — project-level session notes
 *
 * /remember <fact>   append a timestamped bullet to <cwd>/.pi/MEMORY.md
 * /forget            clear the file (with confirm when UI available)
 * /memory            show the current file
 *
 * Notes are included as a bounded prompt section before each agent run.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const MAX_LINES = 120;

function memoryFile(cwd: string): string {
	return path.join(cwd, ".pi", "MEMORY.md");
}

function readNotes(file: string): string {
	if (!fs.existsSync(file)) return "";
	const lines = fs.readFileSync(file, "utf8").split("\n");
	return lines.slice(-MAX_LINES).join("\n");
}

export default function (pi: ExtensionAPI) {
	pi.registerCommand("remember", {
		description: "把一条关键事实写入项目记忆（.pi/MEMORY.md）",
		handler: async (args, ctx) => {
			const text = args.trim();
			if (!text) {
				ctx.ui.notify("用法: /remember <事实描述>", "info");
				return;
			}
			const file = memoryFile(ctx.cwd);
			fs.mkdirSync(path.dirname(file), { recursive: true });
			const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
			fs.appendFileSync(file, `- [${stamp}] ${text}\n`);
			ctx.ui.notify(`已记入 ${path.relative(ctx.cwd, file) || file}`, "info");
		},
	});

	pi.registerCommand("forget", {
		description: "清空项目记忆文件",
		handler: async (_args, ctx) => {
			const file = memoryFile(ctx.cwd);
			if (!fs.existsSync(file)) {
				ctx.ui.notify("尚无记忆文件", "info");
				return;
			}
			if (ctx.hasUI) {
				const ok = await ctx.ui.confirm(
					"清空项目记忆",
					`${file}\n\n该操作不可恢复，确认？`,
				);
				if (!ok) return;
			}
			fs.unlinkSync(file);
			ctx.ui.notify("项目记忆已清空", "info");
		},
	});

	pi.registerCommand("memory", {
		description: "查看当前项目记忆",
		handler: async (_args, ctx) => {
			const body = readNotes(memoryFile(ctx.cwd));
			ctx.ui.notify(body || "（空）", "info");
		},
	});

	pi.on("before_agent_start", (event, ctx) => {
		const body = readNotes(memoryFile(ctx.cwd));
		if (!body.trim()) return;
		event.systemPromptOptions.sections.project_memory =
			`项目笔记（背景资料，当前请求优先）：\n${body.slice(-6000)}`;
	});
}
