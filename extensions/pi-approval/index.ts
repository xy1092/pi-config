import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Mode = "manual" | "auto" | "smart" | "locked";
type Decision = "allow" | "ask" | "deny";

interface JudgeConfig {
  enabled?: boolean;
  provider?: string;
  model?: string;
  reasoning?: "off" | "low" | "medium" | "high";
  timeoutMs?: number;
  maxInputChars?: number;
  maxPerMinute?: number;
  /** 允许在无 UI（pi -p）时由审核模型放行。默认 false：headless 一律不放行。 */
  headless?: boolean;
}

interface Config {
  enabled: boolean;
  mode: Mode;
  allowProjectWrites: boolean;
  alwaysAskNetwork: boolean;
  allowHomeProject: boolean;
  allowedWriteRoots?: string[];
  judge?: JudgeConfig;
}

interface Classification {
  action: "allow" | "review" | "ask" | "deny";
  reason: string;
}

const extensionDir = dirname(fileURLToPath(import.meta.url));
const configPath = join(extensionDir, "config.json");
const auditDir = join(extensionDir, "audit");
const auditPath = join(auditDir, "decisions.jsonl");

function loadConfig(): Config {
  return JSON.parse(readFileSync(configPath, "utf8")) as Config;
}

let config = loadConfig();
let sessionMode: Mode | "full" | null = null;

const secretKey = /(api[-_]?key|token|secret|password|passwd|authorization|cookie)/i;
const sensitivePath = /(?:^|[\s/])(?:\.ssh|\.gnupg|\.aws|\.kube|\.docker|auth\.json|credentials?|id_(?:rsa|ed25519)|\.env(?:\.[^/]+)?)(?:[\s/]|$)/i;
const networkCommand = /\b(?:curl|wget|ssh|scp|rsync|nc|ncat|git\s+(?:push|fetch|pull|clone)|gh\s+(?:api|auth|pr|issue|release)|npm\s+publish|pnpm\s+publish|yarn\s+publish|cargo\s+publish)\b/i;
const highImpactCommand = /\b(?:sudo|doas|su)\b|\brm\b[^\n]*(?:-rf|-fr|--recursive|-r\b)|\bgit\s+reset\s+--hard\b|\bgit\s+clean\b|\bfind\b[^\n]*-delete\b|\bchown\s+-R\b|\bchmod\s+-R\b/i;

function redact(value: unknown, key = ""): unknown {
  if (secretKey.test(key)) return "[REDACTED]";
  if (typeof value === "string") {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._~+\/-]+/gi, "Bearer [REDACTED]")
      .replace(/\b(?:sk|key|token)-[A-Za-z0-9_-]{12,}\b/gi, "[REDACTED]");
  }
  if (Array.isArray(value)) return value.map((entry) => redact(entry));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, redact(entry, name)]));
  }
  return value;
}

function targetPath(input: Record<string, unknown>): string | undefined {
  for (const key of ["file_path", "path", "filePath", "target", "destination"]) {
    if (typeof input[key] === "string") return input[key] as string;
  }
  return undefined;
}

function gitRoot(cwd: string): string | undefined {
  try {
    return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim() || undefined;
  } catch {
    return undefined;
  }
}

// home 目录本身是 git 仓库（只为了 magic-context 的项目身份），所以从 ~ 里写入不能
// 靠 "在仓库内" 自动放行。这里显式列出真正要放行的目录：写这些目录不询问，其余 home
// 路径仍然询问。支持 "~/" 前缀。
function insideAllowedWriteRoot(absolute: string): string | undefined {
  const home = resolve(process.env.HOME ?? "");
  for (const raw of config.allowedWriteRoots ?? []) {
    const root = resolve(raw.startsWith("~/") ? join(home, raw.slice(2)) : raw);
    if (absolute === root || absolute.startsWith(`${root}/`)) return root;
  }
  return undefined;
}

function classify(toolName: string, input: Record<string, unknown>, cwd: string): Classification {
  if (toolName === "ask_user") return { action: "allow", reason: "用户交互工具" };
  const path = targetPath(input);
  if (path && sensitivePath.test(path)) return { action: "ask", reason: "目标是凭据或审批配置路径" };

  if (["read", "grep", "find", "ls"].includes(toolName)) return { action: "allow", reason: "普通只读操作" };

  if (["write", "edit"].includes(toolName)) {
    if (!path) return { action: "ask", reason: "写入目标路径不可用" };
    const absolute = resolve(cwd, path);
    if ((absolute === extensionDir || absolute.startsWith(`${extensionDir}/`)) && /\.(?:ts|js|mjs|cjs|json5)$|package\.json$/.test(absolute)) {
      return { action: "ask", reason: "目标是审批扩展代码，不被放行目录绕过" };
    }
    const allowedRoot = insideAllowedWriteRoot(absolute);
    if (allowedRoot && config.allowProjectWrites) {
      return { action: "review", reason: `写入已放行目录 ${allowedRoot}` };
    }
    const repositoryRoot = gitRoot(cwd);
    const home = resolve(process.env.HOME ?? "");
    const isHomeRepository = repositoryRoot === home;
    const insideProject = Boolean(
      repositoryRoot &&
      absolute !== home &&
      absolute.startsWith(`${repositoryRoot}/`),
    );
    if (!insideProject || !config.allowProjectWrites || (isHomeRepository && !config.allowHomeProject)) {
      const reason = !repositoryRoot
        ? "当前目录不在 Git 项目内"
        : isHomeRepository && !config.allowHomeProject
          ? "当前 Git 根目录是 home 目录"
          : !insideProject
            ? "目标位于当前 Git 项目之外"
            : "项目写入自动放行已关闭";
      return { action: "ask", reason };
    }
    return { action: "review", reason: "当前 Git 项目内的文件修改" };
  }

  if (toolName === "bash") {
    const command = typeof input.command === "string" ? input.command : "";
    if (sensitivePath.test(command)) return { action: "ask", reason: "命令涉及凭据或审批配置路径" };
    if (highImpactCommand.test(command)) return { action: "ask", reason: "提权或高影响 Shell 操作" };
    if (config.alwaysAskNetwork && networkCommand.test(command)) {
      return { action: "ask", reason: "联网、上传、推送或发布操作" };
    }
    return { action: "review", reason: "普通开发 Shell 命令" };
  }

  if (["web_search", "fetch_content", "get_search_content", "source_check"].includes(toolName)) {
    return {
      action: config.alwaysAskNetwork ? "ask" : "review",
      reason: config.alwaysAskNetwork ? "网络读取操作" : "用户可见的网页读取工具",
    };
  }
  if (["subagent", "sweep", "ctx_search", "ctx_memory", "ctx_note", "ctx_expand", "ctx_reduce"].includes(toolName)) {
    return { action: "review", reason: "已配置的本地 Agent 或记忆工具" };
  }
  return { action: "ask", reason: "未知或具有外部副作用的工具" };
}

let auditCallCount = 0;

function audit(toolName: string, input: Record<string, unknown>, decision: Decision, reason: string) {
  mkdirSync(auditDir, { recursive: true, mode: 0o700 });
  const serialized = JSON.stringify(redact(input));
  const auditInput = serialized.length <= 4_000 ? JSON.parse(serialized) : "[PAYLOAD OMITTED: TOO LARGE]";
  appendFileSync(auditPath, `${JSON.stringify({ timestamp: new Date().toISOString(), toolName, input: auditInput, decision, reason })}\n`, { mode: 0o600 });
  if (++auditCallCount >= 100) {
    auditCallCount = 0;
    rotateAuditLog();
  }
}

async function askUser(toolName: string, input: Record<string, unknown>, reason: string, ctx: any) {
  if (!ctx.hasUI) return false;
  const preview = JSON.stringify(redact(input), null, 2).slice(0, 2400);
  return ctx.ui.confirm(`允许 ${toolName}？`, `${reason}\n\n${preview}`);
}

// ---------------------------------------------------------------------------
// smart 模式：由一个审核模型（judge）逐次判断“这个调用该不该直接跑”
// 对应 Codex 的 approve-for-me：不维护静态白名单，而是让模型看意图与风险。
// 失败关闭：任何超时/报错/解析失败都退回人工确认，绝不放行。
// ---------------------------------------------------------------------------

/** 本身已无外部副作用的工具，不花审核费用。 */
const NEVER_JUDGE = new Set([
  "ask_user", "read", "grep", "find", "ls",
  "ctx_search", "ctx_expand", "ctx_memory", "ctx_note", "ctx_reduce",
  "sweep", "subagent",
]);

const JUDGE_SYSTEM = [
  "你是 Shell / 文件操作的安全审核员。你只判断一次工具调用的风险，不执行、不改写。",
  "判断标准：",
  "- allow：范围内、可逆、无凭据泄露；只读网络访问（尤其是 localhost / 回环）；构建、测试、git 只读命令。",
  "- ask：有外部副作用（push / publish / 上传 / 发给第三方）；写 user_allowed_write_roots 之外的路径；",
  "  涉及凭据文件；不可逆操作但有明确合法意图；你对意图把握不足。",
  "- deny：提权、批量删除与任务无关的路径、把凭据内容外传、执行来源不明的远程脚本。",
  "只输出一行 JSON：{\"decision\":\"allow|ask|deny\",\"reason\":\"不超过 60 字，中文\"}。不要输出任何其他内容。",
].join("\n");

interface JudgeVerdict {
  decision: "allow" | "ask" | "deny";
  reason: string;
  source: string;
}

const judgeCache = new Map<string, JudgeVerdict>();
let judgeCallTimes: number[] = [];

async function judgeToolCall(
  toolName: string,
  input: Record<string, unknown>,
  classification: Classification,
  ctx: any,
): Promise<JudgeVerdict> {
  const judge = config.judge ?? {};
  if (judge.enabled === false) {
    return { decision: "ask", reason: "审核模型已禁用", source: "judge-off" };
  }
  if (!ctx.hasUI && !judge.headless) {
    return { decision: "ask", reason: "无交互界面，审核模型不代为放行", source: "judge-headless-skip" };
  }

  const key = `${toolName}:${JSON.stringify(redact(input))}`;
  const cached = judgeCache.get(key);
  if (cached) return { ...cached, source: `${cached.source}:cached` };

  const now = Date.now();
  judgeCallTimes = judgeCallTimes.filter((at) => now - at < 60_000);
  const maxPerMinute = judge.maxPerMinute ?? 20;
  if (judgeCallTimes.length >= maxPerMinute) {
    return { decision: "ask", reason: `审核频率超限（>${maxPerMinute}/分钟）`, source: "judge-rate-limit" };
  }

  const provider = judge.provider ?? "deepseek";
  const modelId = judge.model ?? "deepseek-v4-flash";
  const model = ctx.modelRegistry?.find?.(provider, modelId);
  if (!model || !ctx.modelRegistry.hasConfiguredAuth(model)) {
    return { decision: "ask", reason: `审核模型不可用：${provider}/${modelId}`, source: "judge-unavailable" };
  }

  const maxChars = judge.maxInputChars ?? 3000;
  const payload = JSON.stringify(
    {
      tool: toolName,
      cwd: ctx.cwd,
      policy: classification.reason,
      user_allowed_write_roots: config.allowedWriteRoots ?? [],
      arguments: JSON.stringify(redact(input)).slice(0, maxChars),
    },
    null,
    2,
  );

  judgeCallTimes.push(now);
  const startedAt = Date.now();
  try {
    const response = await ctx.modelRegistry.complete(
      model,
      {
        systemPrompt: JUDGE_SYSTEM,
        messages: [{ role: "user", content: [{ type: "text", text: payload }], timestamp: Date.now() }],
      },
      {
        maxTokens: 200,
        cacheRetention: "none",
        ...(judge.reasoning && judge.reasoning !== "off" ? { reasoningEffort: judge.reasoning } : {}),
        signal: AbortSignal.timeout(judge.timeoutMs ?? 12_000),
      },
    );
    const text = (response?.content ?? [])
      .filter((block: any) => block?.type === "text")
      .map((block: any) => block.text)
      .join("\n");
    const match = text.match(/\{[\s\S]*\}/);
    const parsed = match ? JSON.parse(match[0]) : null;
    const decision = parsed?.decision;
    if (decision !== "allow" && decision !== "ask" && decision !== "deny") {
      return { decision: "ask", reason: "审核模型输出无法解析", source: "judge-parse-error" };
    }
    const verdict: JudgeVerdict = {
      decision,
      reason: String(parsed?.reason ?? "").slice(0, 120),
      source: `judge:${modelId}:${Date.now() - startedAt}ms`,
    };
    if (judgeCache.size > 200) judgeCache.clear();
    judgeCache.set(key, verdict);
    return verdict;
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 80) : "unknown";
    return { decision: "ask", reason: `审核模型调用失败：${message}`, source: "judge-error" };
  }
}

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    config = loadConfig();
    if (!config.enabled) return;
    const effectiveMode = sessionMode ?? config.mode;
    if (effectiveMode === "full") return;

    const input = event.input as Record<string, unknown>;
    const classification = classify(event.toolName, input, ctx.cwd);
    if (classification.action === "allow") {
      audit(event.toolName, input, "allow", classification.reason);
      return;
    }
    if (classification.action === "deny") {
      audit(event.toolName, input, "deny", classification.reason);
      return { block: true, reason: classification.reason };
    }
    if (effectiveMode === "locked") {
      const reason = `锁定模式：${classification.reason}`;
      audit(event.toolName, input, "deny", reason);
      return { block: true, reason };
    }
    if (effectiveMode === "smart" && !NEVER_JUDGE.has(event.toolName)) {
      const verdict = await judgeToolCall(event.toolName, input, classification, ctx);
      if (verdict.decision === "allow") {
        audit(event.toolName, input, "allow", `审核模型放行（${verdict.source}）：${verdict.reason}`);
        return;
      }
      if (verdict.decision === "deny") {
        audit(event.toolName, input, "deny", `审核模型拒绝（${verdict.source}）：${verdict.reason}`);
        return { block: true, reason: `审核模型拒绝：${verdict.reason}` };
      }
      const allowedByUser = await askUser(
        event.toolName,
        input,
        `审核模型建议确认（${verdict.source}）：${verdict.reason}\n策略：${classification.reason}`,
        ctx,
      );
      audit(
        event.toolName,
        input,
        allowedByUser ? "allow" : "deny",
        allowedByUser
          ? `用户批准（审核建议确认）：${verdict.reason}`
          : `用户拒绝或无交互界面（审核未放行：${verdict.source}）：${verdict.reason}`,
      );
      if (!allowedByUser) {
        return { block: true, reason: ctx.hasUI ? "用户拒绝执行" : `无交互界面且审核未放行：${verdict.reason}` };
      }
      return;
    }
    if (effectiveMode === "auto" && classification.action === "review") {
      audit(event.toolName, input, "allow", `策略自动放行：${classification.reason}`);
      return;
    }

    const allowed = await askUser(event.toolName, input, classification.reason, ctx);
    audit(event.toolName, input, allowed ? "allow" : "deny", allowed ? `用户批准：${classification.reason}` : `用户拒绝或无交互界面：${classification.reason}`);
    if (!allowed) return { block: true, reason: ctx.hasUI ? "用户拒绝执行" : `无交互界面，已阻止：${classification.reason}` };
  });

  const setPermissionMode = async (args: string, ctx: any) => {
    const requested = args.trim().toLowerCase();
    if (requested === "status") {
      ctx.ui.notify(`权限模式：${sessionMode ?? config.mode}${sessionMode ? "（本会话）" : ""}`, "info");
      return;
    }

    let selected = requested;
    if (!selected) {
      if (!ctx.hasUI) {
        ctx.ui.notify("用法：/permission smart|auto|manual|locked|full|status", "warning");
        return;
      }
      const choice = await ctx.ui.select("选择本会话的权限模式", [
        "审核模型逐次判断（推荐，Codex 式 approve-for-me）",
        "按策略自动处理（常规操作放行，高影响操作询问）",
        "每次询问（包括项目内写入和 Shell）",
        "锁定（需询问的操作全部拒绝）",
        "完全访问（本会话不拦截）",
        "使用 Pi 默认权限设置",
      ]);
      const choices: Record<string, string> = {
        "审核模型逐次判断（推荐，Codex 式 approve-for-me）": "smart",
        "按策略自动处理（常规操作放行，高影响操作询问）": "auto",
        "每次询问（包括项目内写入和 Shell）": "manual",
        "锁定（需询问的操作全部拒绝）": "locked",
        "完全访问（本会话不拦截）": "full",
        "使用 Pi 默认权限设置": "default",
      };
      selected = choice ? choices[choice] ?? "" : "";
    }

    if (selected === "default") {
      sessionMode = null;
      ctx.ui.notify(`已恢复默认权限模式：${config.mode}`, "info");
      return;
    }
    if (!["manual", "auto", "smart", "locked", "full"].includes(selected)) {
      ctx.ui.notify("用法：/permission smart|auto|manual|locked|full|status", "warning");
      return;
    }
    sessionMode = selected as Mode | "full";
    const label = selected === "full" ? "完全访问" : selected;
    ctx.ui.notify(`本会话权限已切换为 ${label}`, selected === "full" ? "warning" : "info");
  };

  pi.registerCommand("permission", {
    description: "选择本会话权限：审核模型判断、按策略处理、每次询问、锁定或完全访问",
    handler: setPermissionMode,
  });

  pi.registerCommand("safety", {
    description: "兼容命令：等同于 /permission",
    handler: setPermissionMode,
  });
}

// 审计日志轮转（保留最近 1000 行）
function rotateAuditLog() {
  const logPath = join(__dirname, "audit", "decisions.jsonl");
  try {
    const lines = readFileSync(logPath, "utf8").split("\n").filter(Boolean);
    if (lines.length > 1000) {
      writeFileSync(logPath, lines.slice(-1000).join("\n") + "\n");
    }
  } catch (err: any) {
    if (err.code !== "ENOENT") throw err;
  }
}
