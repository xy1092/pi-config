/**
 * pi-work receipts: compact model-visible launch/completion receipts for pi-subagents.
 *
 * Goal: the parent model sees a bounded receipt (run/child identity, real terminal
 * state, acceptance digest, allowlisted artifact paths) instead of the child's raw
 * output. Host-side metadata is never rewritten:
 *
 *   - `tool_result` replaces only `content`; `details`, `usage`, `structuredContent`
 *     and `isError` are passed through untouched. That keeps pi-subagents'
 *     `details.results[]`, `/subagent-cost`, Fleet/bg_wait projections and the
 *     Herdr/clavis desktop observer metadata intact.
 *   - `context` rewrites the *request projection* of two exact trusted custom
 *     message types (`subagent-notify`, `subagent-incremental-child-notify`).
 *     Their persisted `content` stays as pi-subagents wrote it; see README.md for
 *     why pre-persistence rewriting is unsafe in pi-subagents 0.83.0.
 *
 * Nothing here decides whether a run starts, wakes, pauses or is approved. Native
 * completion wakes, supervisor requests, control/steering notices and approval
 * tool calls are not intercepted.
 *
 * Checked against:
 *   - Pi 1.4.0 docs: extensions.md (`tool_result`, `context`, `message_end`),
 *     message-types.md (`CustomMessage`, `ToolResultMessage`).
 *   - Vendored `@earendil-works/pi-coding-agent` 1.3.0 dist/core/agent-session.js
 *     `_afterToolCall` (hook result fields) and dist/core/extensions/runner.js
 *     `emitContext` (request-local projection).
 *   - pi-subagents 0.83.0 `src/shared/types.d.ts` (Details/SingleResult),
 *     `src/runs/background/notify.d.ts` (SubagentNotifyDetails/IncrementalChildCompletion),
 *     `src/runs/background/notify.js` (format/action suffix helpers),
 *     `src/runs/foreground/subagent-executor.js` (incremental notice details).
 */

import { isAbsolute, win32 } from "node:path";

export const RECEIPT_PREFIX = "[subagent receipt v1]";
export const RECEIPT_TRUNCATED = "[receipt truncated]";

/** Exact custom message types this extension projects. Everything else is untouched. */
export const ASYNC_NOTICE_CUSTOM_TYPE = "subagent-notify";
export const INCREMENTAL_NOTICE_CUSTOM_TYPE = "subagent-incremental-child-notify";

/** Reference values (not handled): documented for tests and review. */
export const UNHANDLED_CUSTOM_TYPES = [
  "subagent_supervisor_request",
  "subagent_control_notice",
  "subagent_steering_notice",
  "subagent-wait-subscription",
  "subagent_watchdog_warning",
  "subagent-completion-unanswered",
  "subagent-completion-unhandled",
  "subagent-workflow-result-write-failed",
];

const MAX_RECEIPT_CHARS = 6000;
const MAX_CHILD_ROWS = 12;
const MAX_TOKEN_CHARS = 120;
const MAX_TEXT_CHARS = 160;
const MAX_PATH_CHARS = 400;
const MAX_CRITERIA = 8;

const TOOL_MODES = new Set(["single", "parallel", "chain", "workflow"]);
const FOREGROUND_STATUSES = new Set(["completed", "failed", "partial", "paused", "stopped", "detached"]);
const NOTICE_STATUSES = new Set(["completed", "failed", "paused", "stopped"]);

/** Verbatim from pi-subagents 0.83.0 src/shared/parent-wake.js. */
const COMPLETION_ACTION =
  "Read the saved results above and resume the already-authorized parent task, or report completion. If approval is required, explicitly ask the user. Do not silently yield, rerun completed work, or infer new authorization.";
/** Verbatim from pi-subagents 0.83.0 src/runs/background/notify.js HELD_COMPLETION_ACTION. */
const HELD_COMPLETION_ACTION =
  "The user stopped the parent turn. Report these results at the user's next prompt and do not resume the stopped task unless asked.";

const RECEIPT_ACTION_NORMAL =
  "Parent action: read the referenced artifacts, then resume the already-authorized parent task or report completion. If approval is required, explicitly ask the user. Do not poll or infer new authorization.";
const RECEIPT_ACTION_HELD =
  "Parent action: the user stopped the parent turn. Report these receipts at the user's next prompt and do not resume the stopped task unless asked.";

type Obj = Record<string, unknown>;

interface ReceiptsExtensionHost {
  on(event: "tool_result", handler: (event: Obj) => Obj | undefined): () => void;
  on(event: "context", handler: (event: Obj) => { messages: unknown[] } | undefined): () => void;
}

function isRecord(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Obj | undefined {
  return isRecord(value) ? value : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function oneLine(value: unknown, max: number): string | undefined {
  const text = asString(value);
  if (text === undefined) return undefined;
  const clean = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return undefined;
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

/** Failure previews: first line only, whitespace collapsed, bounded. Never a log tail. */
function failurePreview(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? "See local run artifact for details." : undefined;
}

function token(value: unknown, max = MAX_TOKEN_CHARS): string | undefined {
  return oneLine(value, max);
}

function textValue(value: unknown): string | undefined {
  return oneLine(value, MAX_TEXT_CHARS);
}

/** Only absolute paths leave this module; URLs, relative paths and share values are dropped. */
function pathValue(value: unknown): string | undefined {
  const text = asString(value);
  if (text === undefined) return undefined;
  const clean = text.trim();
  if (!clean || /[\u0000-\u001f\u007f]/.test(clean) || clean.length > MAX_PATH_CHARS) return undefined;
  if (!isAbsolute(clean) && !win32.isAbsolute(clean)) return undefined;
  return clean;
}

function refLine(label: string, value: unknown): string | undefined {
  const path = pathValue(value);
  return path === undefined ? undefined : `  ${label}: ${path}`;
}

function formatDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || ms < 0) return undefined;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${seconds}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function formatCount(value: number | undefined): string | undefined {
  if (value === undefined) return undefined;
  return String(Math.trunc(value));
}

function usageLine(usage: unknown): string | undefined {
  const u = asRecord(usage);
  if (!u) return undefined;
  const parts: string[] = [];
  const input = asFiniteNumber(u.input);
  const output = asFiniteNumber(u.output);
  const cacheRead = asFiniteNumber(u.cacheRead);
  const cacheWrite = asFiniteNumber(u.cacheWrite);
  if (input !== undefined) parts.push(`input=${formatCount(input)}`);
  if (output !== undefined) parts.push(`output=${formatCount(output)}`);
  if (cacheRead !== undefined) parts.push(`cacheRead=${formatCount(cacheRead)}`);
  if (cacheWrite !== undefined) parts.push(`cacheWrite=${formatCount(cacheWrite)}`);
  return parts.length ? `  usage: ${parts.join(" ")}` : undefined;
}

function artifactLine(artifacts: unknown): string | undefined {
  const a = asRecord(artifacts);
  if (!a) return undefined;
  const fields: Array<[string, unknown]> = [
    ["input", a.inputPath],
    ["output", a.outputPath],
    ["jsonl", a.jsonlPath],
    ["transcript", a.transcriptPath],
    ["metadata", a.metadataPath],
  ];
  const parts: string[] = [];
  for (const [label, raw] of fields) {
    const path = pathValue(raw);
    if (path) parts.push(`${label}=${path}`);
  }
  return parts.length ? `  artifacts: ${parts.join(" ")}` : undefined;
}

function acceptanceDigest(acceptance: unknown): string | undefined {
  const a = asRecord(acceptance);
  if (!a) return undefined;
  const parts: string[] = [];
  const status = token(a.status, 40);
  if (status) parts.push(`status=${status}`);
  const evidence = token(a.evidenceStatus, 40);
  if (evidence) parts.push(`evidence=${evidence}`);

  const report = asRecord(a.childReport);
  if (report) {
    const criteria = asArray(report.criteriaSatisfied).filter(isRecord);
    if (criteria.length) {
      const shown = criteria.slice(0, MAX_CRITERIA).map((criterion) => {
        const id = token(criterion.id, 40) ?? "?";
        const rawStatus = token(criterion.status, 24) ?? "?";
        return `${id}:${rawStatus}`;
      });
      const more = criteria.length > shown.length ? `,+${criteria.length - shown.length}` : "";
      parts.push(`criteria=${shown.join(",")}${more}`);
    }
    const changed = asArray(report.changedFiles).length;
    if (changed) parts.push(`changedFiles=${changed}`);
    const commands = asArray(report.commandsRun).filter(isRecord);
    if (commands.length) {
      const passed = commands.filter((c) => c.result === "passed").length;
      const failed = commands.filter((c) => c.result === "failed").length;
      const notRun = commands.length - passed - failed;
      const failures = failed ? ` failed=${failed}` : "";
      const skipped = notRun ? ` notRun=${notRun}` : "";
      parts.push(`commands=${commands.length}(pass=${passed}${failures}${skipped})`);
    }
  }
  return parts.length ? `  acceptance: ${parts.join(" ")}` : undefined;
}

function foregroundStatus(result: Obj): string {
  const execution = asRecord(result.execution);
  const projected = execution ? token(execution.status, 24) : undefined;
  if (projected && FOREGROUND_STATUSES.has(projected)) return projected;
  if (result.stopped === true) return "stopped";
  if (result.interrupted === true) return "paused";
  if (result.timedOut === true) return "timed-out";
  if (result.detached === true) return "detached";
  const exitCode = asFiniteNumber(result.exitCode);
  const hasError = typeof result.error === "string" && result.error.trim().length > 0;
  if (hasError || (exitCode !== undefined && exitCode !== 0)) return "failed";
  return "completed";
}

function childRow(result: Obj, position: number): string[] {
  const index = Number.isInteger(result.index) ? (result.index as number) : position;
  const status = foregroundStatus(result);
  const parts = [
    `child[${index}]`,
    `agent=${token(result.agent) ?? "unknown"}`,
    `status=${status}`,
  ];
  const exitCode = asFiniteNumber(result.exitCode);
  if (exitCode !== undefined) parts.push(`exit=${Math.trunc(exitCode)}`);
  const model = token(result.model, 80);
  if (model) parts.push(`model=${model}`);
  const thinking = token(result.thinking, 24);
  if (thinking) parts.push(`thinking=${thinking}`);
  const context = token(result.context, 12);
  if (context) parts.push(`context=${context}`);
  const outputState = token(result.outputState, 12);
  if (outputState) parts.push(`output=${outputState}`);
  const finalOutput = asString(result.finalOutput);
  if (finalOutput !== undefined) parts.push(`outputBytes=${finalOutput.length}`);
  const workflowKey = token(result.workflowKey, 80);
  if (workflowKey) parts.push(`workflowKey=${workflowKey}`);

  const lines = [parts.join(" ")];
  if (status === "failed" || status === "timed-out" || status === "partial") {
    const recovery = asRecord(result.timeoutRecovery);
    const preview = failurePreview(result.error) ?? failurePreview(recovery?.message);
    if (preview) lines.push(`  error: ${preview}`);
  }
  const runId = token(result.runId, 100);
  if (runId) lines.push(`  run: ${runId}`);
  for (const line of [
    refLine("session file", result.sessionFile),
    refLine("output file", result.savedOutputPath),
    refLine("structured output", result.structuredOutputPath),
    refLine("transcript", result.transcriptPath),
    artifactLine(result.artifactPaths),
    acceptanceDigest(result.acceptance),
    usageLine(result.usage),
  ]) {
    if (line) lines.push(line);
  }
  return lines;
}

function workflowChildrenDigest(summary: unknown): string | undefined {
  const s = asRecord(summary);
  if (!s) return undefined;
  const state = token(s.workflowState, 24);
  const children = asArray(s.children).filter(isRecord);
  const counts = new Map<string, number>();
  for (const child of children) {
    const childState = token(child.state, 24) ?? "unknown";
    counts.set(childState, (counts.get(childState) ?? 0) + 1);
  }
  const parts: string[] = [];
  if (state) parts.push(`state=${state}`);
  if (children.length) {
    parts.push(`children=${children.length}`);
    const detail = [...counts.entries()].map(([key, count]) => `${key}:${count}`).join(" ");
    if (detail) parts.push(detail);
  }
  const runIds = children
    .map((child) => token(child.runId, 100))
    .filter((value): value is string => Boolean(value))
    .slice(0, 6);
  const extra = children.length > 6 ? ` +${children.length - 6}` : "";
  const digest = parts.join(" ");
  const ids = runIds.length ? ` runs=${runIds.join(",")}${extra}` : "";
  return digest || ids ? `  workflow: ${digest}${ids}` : undefined;
}

function childRunRows(runs: unknown): string | undefined {
  const rows = asArray(runs).filter(isRecord);
  if (!rows.length) return undefined;
  const shown = rows.slice(0, 6).map((row) => {
    const key = token(row.workflowKey, 60);
    const runId = token(row.runId, 100) ?? "unknown";
    const agent = token(row.agent, 60);
    const status = token(row.status, 24);
    return [key ? `${key}=${runId}` : runId, agent ? `agent=${agent}` : "", status ? `status=${status}` : ""]
      .filter(Boolean)
      .join(" ");
  });
  const extra = rows.length > shown.length ? ` +${rows.length - shown.length}` : "";
  return `  children: ${shown.join(", ")}${extra}`;
}

function childOutputRows(outputs: unknown): string[] {
  const rows = asArray(outputs).filter(isRecord);
  if (!rows.length) return [];
  const lines: string[] = [];
  for (const row of rows.slice(0, 6)) {
    const key = token(row.workflowKey, 60);
    const runId = token(row.runId, 100);
    const agent = token(row.agent, 60);
    const status = token(row.status, 24);
    const header = [key ? `${key}:` : "", runId ?? "unknown", agent ? `agent=${agent}` : "", status ? `status=${status}` : ""]
      .filter(Boolean)
      .join(" ");
    lines.push(`  child output ${header}`);
    for (const [label, raw] of [
      ["saved", row.savedOutputPath],
      ["artifact", row.outputArtifactPath],
      ["structured", row.structuredOutputPath],
    ] as Array<[string, unknown]>) {
      const path = pathValue(raw);
      if (path) lines.push(`    ${label}: ${path}`);
    }
    const error = failurePreview(row.error);
    if (error) lines.push(`    error: ${error}`);
  }
  if (rows.length > 6) lines.push(`  child outputs: +${rows.length - 6} more`);
  return lines;
}

function watchdogBlockerLines(blockers: unknown): string[] {
  const rows = asArray(blockers).filter(isRecord);
  if (!rows.length) return [];
  const lines = [`  watchdog blockers: ${rows.length}`];
  for (const row of rows.slice(0, 3)) {
    const agent = token(row.agent, 60) ?? "unknown";
    const summary = textValue(row.summary);
    const state = row.stalemate === true ? "stalemate" : row.addressed === true ? "addressed" : "unaddressed";
    if (summary) lines.push(`    - ${agent}: ${summary} (${state})`);
  }
  if (rows.length > 3) lines.push(`    +${rows.length - 3} more`);
  return lines;
}

function noticeAction(originalContent: unknown): string | undefined {
  if (typeof originalContent !== "string") return undefined;
  const content = originalContent.trimEnd();
  if (content.endsWith(HELD_COMPLETION_ACTION)) return RECEIPT_ACTION_HELD;
  if (content.endsWith(COMPLETION_ACTION)) return RECEIPT_ACTION_NORMAL;
  const lastLine = content.split(/\r?\n/).pop() ?? "";
  if (lastLine.startsWith("Parent action: ")) return RECEIPT_ACTION_NORMAL;
  return undefined;
}

function finishReceipt(lines: string[]): string {
  const text = lines.filter(Boolean).join("\n");
  if (text.length <= MAX_RECEIPT_CHARS) return text;
  const cut = text.slice(0, MAX_RECEIPT_CHARS - RECEIPT_TRUNCATED.length - 1);
  const lastNewline = cut.lastIndexOf("\n");
  const body = lastNewline > 0 ? cut.slice(0, lastNewline) : cut;
  return `${body}\n${RECEIPT_TRUNCATED}`;
}

/**
 * Receipt text for a foreground (or detached-launch) `subagent` tool result.
 * Returns undefined for anything that is not a completed foreground shape:
 * management actions, async launch acknowledgements, dispatch errors with no
 * result rows, nested calls, and non-subagent tools stay exactly as produced.
 */
export function buildToolResultReceipt(event: unknown): string | undefined {
  const e = asRecord(event);
  if (!e) return undefined;
  if (e.toolName !== "subagent") return undefined;
  if (typeof e.parentToolCallId === "string") return undefined;
  const details = asRecord(e.details);
  if (!details) return undefined;
  const mode = token(details.mode, 24);
  if (!mode || !TOOL_MODES.has(mode)) return undefined;
  const results = asArray(details.results).filter(isRecord);
  if (!results.length) {
    const asyncId = token(details.asyncId, 100);
    if (!asyncId || e.isError === true) return undefined;
    return finishReceipt([
      `${RECEIPT_PREFIX} launched run=${asyncId}`,
      refLine("async dir", details.asyncDir) ?? "",
      "Return control now. Native completion will wake the session.",
    ]);
  }

  const lines: string[] = [];
  const header = [`${RECEIPT_PREFIX} tool mode=${mode}`, `children=${results.length}`];
  const runId = token(details.runId, 100);
  if (runId) header.push(`run=${runId}`);
  if (details.timedOut === true) header.push("timedOut=true");
  if (details.stopped === true) header.push("stopped=true");
  lines.push(header.join(" "));

  for (const line of [
    refLine("workflow receipt", details.workflowReceiptPath),
    refLine("async dir", details.asyncDir),
    workflowChildrenDigest(details.workflowChildren),
  ]) {
    if (line) lines.push(line);
  }

  for (const [position, result] of results.slice(0, MAX_CHILD_ROWS).entries()) {
    lines.push(...childRow(result, position));
  }
  if (results.length > MAX_CHILD_ROWS) {
    lines.push(`... +${results.length - MAX_CHILD_ROWS} more children (see receipt artifacts)`);
  }
  const statuses = results.slice(0, MAX_CHILD_ROWS).map((result) => foregroundStatus(result));
  if (statuses.includes("detached")) {
    lines.push(
      'Detached child continues; recover it with subagent({ action: "status", id: "<run>" }) or bg_wait({ id: "<run>" }); do not launch a replacement.',
    );
  }
  if (statuses.includes("paused")) {
    lines.push("Paused after interrupt; waiting for an explicit next action.");
  }
  return finishReceipt(lines);
}

/** Receipt text for one `subagent-notify` completion notice (async final). */
export function buildAsyncNoticeReceipt(details: unknown, originalContent?: unknown): string | undefined {
  const d = asRecord(details);
  if (!d) return undefined;
  const runs = asArray(d.runs).filter(isRecord);
  if (!runs.length) return undefined;

  const lines: string[] = [`${RECEIPT_PREFIX} async completion runs=${runs.length}`];
  for (const run of runs.slice(0, MAX_CHILD_ROWS)) {
    const statusRaw = token(run.status, 24);
    const status = statusRaw && NOTICE_STATUSES.has(statusRaw) ? statusRaw : "unknown";
    const parts = [
      `run=${token(run.runId, 100) ?? "unknown"}`,
      `agent=${token(run.agent) ?? "unknown"}`,
      `status=${status}`,
    ];
    const source = token(run.source, 24);
    if (source) parts.push(`source=${source}`);
    const duration = formatDuration(asFiniteNumber(run.durationMs));
    if (duration) parts.push(`duration=${duration}`);
    lines.push(parts.join(" "));

    for (const line of [
      refLine("async dir", run.asyncDir),
      refLine("workflow receipt", run.workflowReceiptPath),
      refLine("session file", run.sessionValue),
      refLine("handoff", run.handoffPath),
    ]) {
      if (line) lines.push(line);
    }
    const workflowRunId = token(run.workflowRunId, 100);
    if (workflowRunId) lines.push(`  workflow run: ${workflowRunId}`);
    const childRuns = childRunRows(run.childRuns);
    if (childRuns) lines.push(childRuns);
    lines.push(...childOutputRows(run.childOutputs));
    lines.push(...watchdogBlockerLines(run.watchdogBlockers));
  }
  if (runs.length > MAX_CHILD_ROWS) {
    lines.push(`... +${runs.length - MAX_CHILD_ROWS} more runs`);
  }
  const action = noticeAction(originalContent);
  if (action) lines.push("", action);
  return finishReceipt(lines);
}

/** Receipt text for one `subagent-incremental-child-notify` workflow-child notice. */
export function buildIncrementalNoticeReceipt(details: unknown, originalContent?: unknown): string | undefined {
  const d = asRecord(details);
  if (!d) return undefined;
  const childKey = token(d.childKey, 80);
  const outcomeRaw = token(d.outcome, 24);
  if (!childKey || !outcomeRaw || !NOTICE_STATUSES.has(outcomeRaw)) return undefined;

  const lines = [`${RECEIPT_PREFIX} workflow child outcome=${outcomeRaw} child=${childKey}`];
  const action = noticeAction(originalContent);
  if (action) lines.push("", action);
  return finishReceipt(lines);
}

/**
 * A `tool_result` hook return value, or undefined to leave the result unchanged.
 * Only `content` is replaced; metadata other consumers read is passed through.
 */
export function projectToolResult(event: unknown): Obj | undefined {
  const e = asRecord(event);
  if (!e) return undefined;
  const receipt = buildToolResultReceipt(e);
  if (!receipt) return undefined;
  const content = asArray(e.content).filter(isRecord);
  if (content.length === 1 && content[0].type === "text" && asString(content[0].text)?.startsWith(RECEIPT_PREFIX)) {
    return undefined;
  }
  const next: Obj = { content: [{ type: "text", text: receipt }] };
  if (e.details !== undefined) next.details = e.details;
  if (e.usage !== undefined) next.usage = e.usage;
  if (e.structuredContent !== undefined) next.structuredContent = e.structuredContent;
  if (e.isError !== undefined) next.isError = e.isError;
  return next;
}

/** Request-local projection of one message, or undefined when it must stay as-is. */
export function projectMessage(message: unknown): Obj | undefined {
  const m = asRecord(message);
  if (!m) return undefined;

  if (m.role === "custom") {
    const customType = asString(m.customType);
    if (customType !== ASYNC_NOTICE_CUSTOM_TYPE && customType !== INCREMENTAL_NOTICE_CUSTOM_TYPE) return undefined;
    const original = asString(m.content);
    if (original === undefined || original.startsWith(RECEIPT_PREFIX)) return undefined;
    const receipt =
      customType === ASYNC_NOTICE_CUSTOM_TYPE
        ? buildAsyncNoticeReceipt(m.details, original)
        : buildIncrementalNoticeReceipt(m.details, original);
    if (!receipt) return undefined;
    // Keep role/customType/display/details/timestamp; only the model-visible text changes.
    return { ...m, content: receipt };
  }

  if (m.role === "toolResult" && m.toolName === "subagent") {
    const receipt = buildToolResultReceipt(m);
    if (!receipt) return undefined;
    const content = asArray(m.content).filter(isRecord);
    if (content.length === 1 && content[0].type === "text" && asString(content[0].text)?.startsWith(RECEIPT_PREFIX)) {
      return undefined;
    }
    return { ...m, content: [{ type: "text", text: receipt }] };
  }

  return undefined;
}

/** Project a request message list. Returns the same array reference when nothing changed. */
export function projectMessages(messages: readonly unknown[]): unknown[] {
  let changed = false;
  const next = messages.map((message) => {
    const projected = projectMessage(message);
    if (!projected) return message;
    changed = true;
    return projected;
  });
  return changed ? next : (messages as unknown[]);
}

export function registerReceipts(pi: ReceiptsExtensionHost): void {
  pi.on("tool_result", (event) => projectToolResult(event));
  pi.on("context", (event) => {
    if (!Array.isArray(event.messages)) return undefined;
    const messages = projectMessages(event.messages);
    return messages === event.messages ? undefined : { messages };
  });
}

export default registerReceipts;
