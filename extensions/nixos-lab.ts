import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";
import {
  LAB_ACTIVE_ENV,
  LAB_SCRIPT_PATH,
  LAB_SUBCOMMANDS,
  LAB_SYSTEM_NOTICE,
  buildLabExecArgv,
  canEnableLabInContext,
  defaultExecRunner,
  formatLabStatus,
  parseLabArgs,
  queryLabStatus,
} from "./nixos-lab/core.ts";

const COMPLETIONS = [
  { value: "on", label: "on", description: "接入已启动的 pi-lab 容器（需先在终端 just lab-up）" },
  { value: "off", label: "off", description: "切回默认轻量 bwrap 沙箱" },
  { value: "status", label: "status", description: "查看当前沙箱模式与 pi-lab 容器状态" },
  { value: "switch", label: "switch", description: "宿主机 build 并热切换到容器（免宿主机 sudo）" },
  { value: "worktree", label: "worktree", description: "管理隔离实验工作树 ~/tmp/nixos-lab-wt" },
  { value: "promote", label: "promote", description: "查看 worktree 相对 /etc/nixos 的 diff" },
] as const;

export default function nixosLabExtension(pi: ExtensionAPI) {
  let labActive = false;

  const setLabState = (active: boolean, ctx?: { ui?: { setStatus?: (id: string, text?: string) => void } }) => {
    labActive = active;
    if (active) {
      process.env[LAB_ACTIVE_ENV] = "1";
      ctx?.ui?.setStatus?.("nixos-lab", "LAB: pi-lab");
    } else {
      delete process.env[LAB_ACTIVE_ENV];
      ctx?.ui?.setStatus?.("nixos-lab", undefined);
    }
  };

  pi.on("session_shutdown", async () => {
    setLabState(false);
  });

  pi.on("before_agent_start", async (event) => {
    if (!labActive) return;
    return {
      systemPrompt: event.systemPrompt + LAB_SYSTEM_NOTICE,
    };
  });

  pi.registerTool({
    name: "lab_exec",
    label: "Lab Exec",
    description:
      "Execute a shell command inside the isolated nixos-lab container (pi-lab) via controlled SSH. Only available when /lab on is active.",
    parameters: Type.Object({
      cmd: Type.String({ description: "Shell command to execute inside the pi-lab container" }),
      workdir: Type.Optional(Type.String({ description: "Optional working directory inside the container" })),
    }),
    async execute(_toolCallId, params) {
      if (!labActive) {
        return {
          content: [
            {
              type: "text",
              text: "拒绝：当前处于默认轻量沙箱（/lab off）。请先确认用户已在终端执行 `just lab-up`，并在交互式 TUI 中执行 `/lab on` 后再调用 lab_exec。",
            },
          ],
          isError: true,
        };
      }
      const argv = buildLabExecArgv(params.cmd, params.workdir);
      const res = await defaultExecRunner(LAB_SCRIPT_PATH, argv, { timeoutMs: 300_000 });
      const combined = [res.stdout.trimEnd(), res.stderr.trimEnd()].filter(Boolean).join("\n");
      const maxChars = 24_000;
      const clipped =
        combined.length > maxChars
          ? combined.slice(0, maxChars) + `\n...[truncated ${combined.length - maxChars} chars]`
          : combined;
      return {
        content: [{ type: "text", text: clipped || `(exit ${res.exitCode})` }],
        details: { exitCode: res.exitCode, container: "pi-lab" },
        isError: res.exitCode !== 0,
      };
    },
  });

  pi.registerCommand("lab", {
    description: `切换 NixOS 完整实验容器开关：/lab [${LAB_SUBCOMMANDS.join(" | ")}]`,
    getArgumentCompletions: (prefix) => {
      const normalized = prefix.trim().toLowerCase();
      if (normalized.includes(" ")) return null;
      const items = COMPLETIONS.filter((item) => item.value.startsWith(normalized));
      return items.length > 0 ? [...items] : null;
    },
    handler: async (args, ctx) => {
      const parsed = parseLabArgs(args);
      if ("error" in parsed) {
        ctx.ui.notify(parsed.error, "warning");
        return;
      }

      if (parsed.action === "status") {
        const status = await queryLabStatus();
        ctx.ui.notify(formatLabStatus(labActive, status), "info");
        return;
      }

      if (parsed.action === "off") {
        setLabState(false, ctx);
        ctx.ui.notify("已切回默认轻量 bwrap 沙箱（容器状态未变，如不再需要可在终端运行 just lab-down）", "info");
        return;
      }

      if (parsed.action === "on") {
        const guard = canEnableLabInContext(ctx);
        if (!guard.ok) {
          ctx.ui.notify(guard.reason!, "warning");
          return;
        }
        const status = await queryLabStatus();
        if (!status || status.state !== "running" || !status.sshReady) {
          ctx.ui.notify(
            "pi-lab 容器未就绪，未自动提权启动。请先在终端运行 `cd /etc/nixos && just lab-up`，然后再执行 `/lab on`。",
            "warning",
          );
          return;
        }
        setLabState(true, ctx);
        ctx.ui.notify(
          `已接入隔离容器 pi-lab（${status.ip}，flake=${status.flakeDir}）；文件工具仍在宿主机 worktree，容器命令请用 lab_exec。恢复轻量模式执行 /lab off。`,
          "info",
        );
        return;
      }

      if (parsed.action === "switch" || parsed.action === "worktree" || parsed.action === "promote") {
        const subArgs =
          parsed.action === "worktree" && parsed.rest.length === 0
            ? ["worktree", "create"]
            : [parsed.action, ...parsed.rest];
        const res = await defaultExecRunner(LAB_SCRIPT_PATH, subArgs, { timeoutMs: 300_000 });
        const out = [res.stdout.trim(), res.stderr.trim()].filter(Boolean).join("\n") || `(exit ${res.exitCode})`;
        ctx.ui.notify(out.slice(0, 2000), res.exitCode === 0 ? "info" : "error");
      }
    },
  });
}
