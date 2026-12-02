// RTK Pi extension — rewrites shell commands to use rtk for token savings.
// Adapted from AkiR1n/akis-pi extensions/rtk.ts (2026-11-28 baseline) for this machine:
// `exec_command` is the primary shell tool here (pi-codex-exec), `bash` is kept as a fallback
// for older sessions/subagents that still declare it. Both are rewritten through the same
// `rtk rewrite` call, and the extension fails open when `rtk` is missing.
//
// Requires: rtk >= 0.23.0 in PATH (this machine runs 1.3.0).
//
// This is a thin delegating extension: all rewrite logic lives in `rtk rewrite`,
// which is the single source of truth (src/discover/registry.rs).
//
// Exit code contract for `rtk rewrite`:
//   0 + stdout  Rewrite found → mutate command
//   1           No RTK equivalent → pass through unchanged
//   3 + stdout  Rewrite (advisory) → mutate command

import type {
  BashToolCallEvent,
  ExtensionAPI,
  ToolCallEvent,
} from "@earendil-works/pi-coding-agent"

const REWRITE_TIMEOUT_MS = 2_000
const MIN_SUPPORTED_RTK_MINOR = 23

// Local reimplementation of the package's `isToolCallEventType("bash", event)` type
// guard. That helper is a value export, so importing it pulls in the whole
// `@earendil-works/pi-coding-agent` barrel at extension load — profiled at ~250ms
// warmed, vs ~10ms for a type-only import. `BashToolCallEvent`/`ToolCallEvent`
// below are type-only imports and are erased at compile time, so they carry none
// of that cost. See #2753.
function isBashToolCallEvent(event: ToolCallEvent): event is BashToolCallEvent {
  return event.toolName === "bash"
}

// The command field of a tool call, or null when this event is not a shell call we rewrite.
// `exec_command` (pi-codex-exec) takes `cmd`; the built-in `bash` tool takes `command`.
type ShellEvent = { toolName: string; input: Record<string, unknown> }
function shellCommandField(event: ToolCallEvent): { event: ShellEvent; field: "cmd" | "command" } | null {
  if (event.toolName === "exec_command") {
    return { event: event as unknown as ShellEvent, field: "cmd" }
  }
  if (isBashToolCallEvent(event)) {
    return { event: event as unknown as ShellEvent, field: "command" }
  }
  return null
}

// Parse "X.Y.Z" semver, return [major, minor, patch] or null.
function parseSemver(raw: string): [number, number, number] | null {
  const m = raw.trim().match(/(\d+)\.(\d+)\.(\d+)/)
  if (!m) return null
  return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)]
}

// Calls `rtk rewrite`; returns the rewritten command or null (pass through).
async function rewriteCommand(
  pi: ExtensionAPI,
  cmd: string,
  signal?: AbortSignal
): Promise<string | null> {
  const result = await pi.exec("rtk", ["rewrite", cmd], {
    timeout: REWRITE_TIMEOUT_MS,
    signal,
  })
  if (result.killed) return null
  if (result.code !== 0 && result.code !== 3) return null
  return result.stdout.trim() || null
}

type StatusContext = {
  ui?: {
    setStatus?: (key: string, text: string) => void
  }
}

// Register before the async version probe so a host cannot miss the handler
// while the probe is in flight. If session_start happens first, retain its
// context and apply the status as soon as the probe reports a failure.
// pi.notify is intentionally not used — OMP wipes it on the initial render.
function registerRtkUnavailableNotice(pi: ExtensionAPI) {
  let reason: string | undefined
  let sessionContext: StatusContext | undefined

  const applyStatus = () => {
    if (!reason || !sessionContext) return
    try {
      sessionContext.ui?.setStatus?.("rtk", `RTK disabled: ${reason}`)
    } catch {
      // Status reporting must never affect the extension's fail-open behavior.
    }
  }

  try {
    pi.on("session_start", (_event: unknown, ctx: unknown) => {
      sessionContext = ctx as StatusContext
      applyStatus()
    })
  } catch {
    // Runtimes without a session_start event: nothing to report.
    return (_reason: string) => {}
  }

  return (nextReason: string) => {
    reason = nextReason
    applyStatus()
  }
}

export default async function (pi: ExtensionAPI) {
  const reportRtkUnavailable = registerRtkUnavailableNotice(pi)

  // Probe rtk version at load time; disables extension if missing or too old.
  let ver: { code: number; stdout: string }
  try {
    ver = await pi.exec("rtk", ["--version"], { timeout: REWRITE_TIMEOUT_MS })
  } catch (err) {
    // Fail open: a missing binary must never make Pi's shell tools unusable.
    reportRtkUnavailable("rtk binary not found in PATH")
    console.warn("[rtk] cannot run `rtk --version` — extension disabled (fail-open)", err)
    return
  }
  if (ver.code !== 0) {
    reportRtkUnavailable("rtk binary not found in PATH")
    console.warn("[rtk] rtk binary not found in PATH — extension disabled")
    return
  }

  // Warn and bail if rtk predates 0.23.0 (when `rtk rewrite` was introduced).
  const parsed = parseSemver(ver.stdout.replace(/^rtk\s+/, ""))
  if (parsed) {
    const [major, minor] = parsed
    if (major === 0 && minor < MIN_SUPPORTED_RTK_MINOR) {
      reportRtkUnavailable(`rtk ${parsed.join(".")} is too old (need >= 0.23.0)`)
      console.warn(`[rtk] rtk ${ver.stdout.trim()} is too old (need >= 0.23.0) — extension disabled`)
      return
    }
  }

  pi.on("tool_call", async (event, ctx) => {
    try {
      const shell = shellCommandField(event)
      if (shell === null) return

      const { field } = shell
      const cmd = shell.event.input[field]
      if (typeof cmd !== "string" || cmd.trim() === "") return

      if (cmd.startsWith("rtk ")) return
      if (process.env.RTK_DISABLED === "1") return

      // Delegate to RTK.
      const rewritten = await rewriteCommand(pi, cmd, ctx.signal)
      if (rewritten && rewritten !== cmd) {
        shell.event.input[field] = rewritten
      }
    } catch (err) {
      // Fail open: never block execution on an unexpected error.
      console.warn("[rtk] unexpected error in tool_call handler; passing through command", err)
      return
    }
  })
}
