import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isFullModeBlockedByLab } from "./nixos-lab/core.ts";

const AUTO_APPROVE_CMD = "permission-system:auto-approve";
const SANDBOX_CMD = "sandbox";

const COMPLETIONS = [
  { value: "on", label: "on", description: "本会话完全放行（auto-approve ON + sandbox OFF）" },
  { value: "off", label: "off", description: "恢复默认保护（auto-approve OFF + sandbox ON）" },
  { value: "status", label: "status", description: "查看权限自动放行与沙箱状态" },
] as const;

export default function fullModeExtension(pi: ExtensionAPI) {
  pi.registerCommand("full", {
    description: "本会话一键切换完全放行模式：/full [on | off | status]",
    getArgumentCompletions: (prefix) => {
      const normalized = prefix.trim().toLowerCase();
      if (normalized.includes(" ")) return null;
      const items = COMPLETIONS.filter((item) => item.value.startsWith(normalized));
      return items.length > 0 ? [...items] : null;
    },
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      const action = (parts[0] ?? "on").toLowerCase();
      if (parts.length > 1 || (action !== "on" && action !== "off" && action !== "status")) {
        ctx.ui.notify("用法: /full [on | off | status]", "warning");
        return;
      }

      if (action === "on" && (!ctx.hasUI || ctx.mode !== "tui")) {
        ctx.ui.notify("拒绝：/full on 仅限交互式 TUI 会话（无头/RPC 不可关闭沙箱）。", "warning");
        return;
      }

      if (action === "on" && isFullModeBlockedByLab()) {
        ctx.ui.notify("拒绝：当前已接入隔离容器（/lab on），无需关闭宿主机沙箱；如确需放行宿主机请先 /lab off。", "warning");
        return;
      }

      if (!ctx.isIdle()) {
        ctx.ui.notify("Agent 正在运行中，请等空闲后再执行 /full（避免命令排队干扰当前轮次）。", "warning");
        return;
      }

      const extCommands = new Set(
        pi.getCommands()
          .filter((cmd) => cmd.source === "extension")
          .map((cmd) => cmd.name),
      );

      const targets: string[] = [];
      if (action === "on") {
        if (extCommands.has(AUTO_APPROVE_CMD)) targets.push(`/${AUTO_APPROVE_CMD} on`);
        if (extCommands.has(SANDBOX_CMD)) targets.push(`/${SANDBOX_CMD} off`);
      } else if (action === "off") {
        if (extCommands.has(AUTO_APPROVE_CMD)) targets.push(`/${AUTO_APPROVE_CMD} off`);
        if (extCommands.has(SANDBOX_CMD)) targets.push(`/${SANDBOX_CMD} on`);
      } else {
        if (extCommands.has(AUTO_APPROVE_CMD)) targets.push(`/${AUTO_APPROVE_CMD} status`);
        if (extCommands.has(SANDBOX_CMD)) targets.push(`/${SANDBOX_CMD} status`);
      }

      if (targets.length === 0) {
        ctx.ui.notify("未检测到 permission-system:auto-approve 或 sandbox 扩展命令。", "warning");
        return;
      }

      // Defer dispatch until after this command handler returns so Pi's command runner
      // is idle when processing each chained extension command.
      const runSequentially = async () => {
        for (const command of targets) {
          pi.sendUserMessage(command, { expandPromptTemplates: true });
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        if (action === "on") {
          ctx.ui.notify("已开启本会话完全放行（auto-approve ON + sandbox OFF）；恢复保护请执行 /full off", "warning");
        } else if (action === "off") {
          ctx.ui.notify("已恢复默认保护（auto-approve OFF + sandbox ON）", "info");
        }
      };

      setTimeout(() => {
        void runSequentially();
      }, 0);
    },
  });
}
