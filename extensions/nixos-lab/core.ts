// nixos-lab 扩展纯逻辑：命令解析、状态格式、受控脚本调用与互斥标识（无 SSH 直连版）。
// 放在 extensions/nixos-lab/core.ts（无 index.ts 的子目录），避免被 Pi 当作顶层扩展加载。

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const LAB_SCRIPT_PATH = "/etc/nixos/scripts/nixos-lab.sh";
export const LAB_ACTIVE_ENV = "PI_NIXOS_LAB_ACTIVE";

export const LAB_SUBCOMMANDS = [
  "up",
  "on",
  "off",
  "down",
  "status",
  "switch",
  "worktree",
  "promote",
] as const;

export type LabSubcommand = (typeof LAB_SUBCOMMANDS)[number];

export interface LabStatus {
  container: string;
  state: string;
  ctlReady: boolean;
  transport: string;
  flakeDir: string;
  memoryBytes: number | null;
  failedUnits: number | null;
}

export interface ParsedLabCommand {
  action: LabSubcommand;
  rest: string[];
}

export interface ExecRunnerResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type ExecRunner = (
  file: string,
  args: string[],
  options?: { timeoutMs?: number },
) => Promise<ExecRunnerResult>;

export const defaultExecRunner: ExecRunner = async (file, args, options = {}) => {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      encoding: "utf8",
      timeout: options.timeoutMs ?? 120_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { stdout: stdout ?? "", stderr: stderr ?? "", exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string };
    return {
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? String(err),
      exitCode: typeof e.code === "number" ? e.code : 1,
    };
  }
};

export function parseLabArgs(raw: string): ParsedLabCommand | { error: string } {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  const action = (parts[0] ?? "status").toLowerCase();
  if (!(LAB_SUBCOMMANDS as readonly string[]).includes(action)) {
    return { error: `用法: /lab [${LAB_SUBCOMMANDS.join(" | ")}]` };
  }
  return { action: action as LabSubcommand, rest: parts.slice(1) };
}

export function canEnableLabInContext(ctx: { hasUI?: boolean; mode?: string }): {
  ok: boolean;
  reason?: string;
} {
  if (!ctx.hasUI || ctx.mode !== "tui") {
    return {
      ok: false,
      reason: "拒绝：/lab up|on|down 仅限交互式 TUI 会话（无头/RPC 模式禁止操作容器）。",
    };
  }
  return { ok: true };
}

export function isFullModeBlockedByLab(env: Record<string, string | undefined> = process.env): boolean {
  return env[LAB_ACTIVE_ENV] === "1";
}

export function formatLabStatus(sessionActive: boolean, status: LabStatus | null): string {
  const modeLabel = sessionActive ? "full (pi-lab container)" : "lightweight (bwrap)";
  if (!status) {
    return `当前模式: ${modeLabel}\n容器状态: unavailable（未找到 ${LAB_SCRIPT_PATH} 或查询失败）`;
  }
  const memMb = status.memoryBytes !== null ? `${Math.round(status.memoryBytes / (1024 * 1024))} MiB` : "n/a";
  const lines = [
    `当前模式: ${modeLabel}`,
    `容器状态: ${status.container} = ${status.state} (ctlReady=${status.ctlReady}, transport=${status.transport})`,
    `Flake 目录: ${status.flakeDir}`,
    `内存占用: ${memMb}`,
  ];
  if (status.failedUnits !== null) {
    lines.push(`失败单元: ${status.failedUnits}`);
  }
  return lines.join("\n");
}

export function buildLabExecArgv(cmd: string, workdir?: string): string[] {
  const args = ["exec"];
  if (workdir && workdir.trim()) {
    args.push("--workdir", workdir.trim());
  }
  args.push("--", "bash", "-lc", cmd);
  return args;
}

export async function queryLabStatus(
  scriptPath = LAB_SCRIPT_PATH,
  runner: ExecRunner = defaultExecRunner,
): Promise<LabStatus | null> {
  if (!existsSync(scriptPath)) return null;
  const res = await runner(scriptPath, ["status", "--json"], { timeoutMs: 10_000 });
  if (res.exitCode !== 0) return null;
  try {
    return JSON.parse(res.stdout) as LabStatus;
  } catch {
    return null;
  }
}

export const LAB_SYSTEM_NOTICE =
  "\n\n[nixos-lab 容器模式已启用] 当前文件工具（read/edit/write）仍操作宿主机 worktree（如 ~/tmp/nixos-lab-wt），" +
  "验证系统状态或运行容器内命令请调用 `lab_exec`（通过 nixos-container 原生直连 pi-lab，无 SSH）；热切换配置可执行 " +
  "`/lab switch`。切回轻量沙箱用 `/lab off`，停止容器用 `/lab down`。";
