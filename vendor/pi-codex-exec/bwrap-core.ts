/**
 * pi-codex-exec — Linux `bubblewrap` (bwrap) sandbox backend.
 *
 * Single source of truth for the bwrap argument table. The running copy in
 * `~/.pi/vendor/pi-codex-exec/index.ts` imports this file directly so there is
 * exactly one implementation to patch, test and archive.
 *
 * Design contract:
 *   - `buildBwrapArgs(options)` is a pure argument builder: given the same
 *     inputs (and the same injected `exists` / `realpath` predicates) it returns
 *     the same argv. It performs no process spawning and no writes.
 *   - The **only** writable root derived from user/model input is the Pi session
 *     cwd (or its validated git root). `exec_command({ workdir })` may only
 *     change `--chdir`; it never contributes a `--bind`.
 *   - Read-only control planes and credential masks are appended *after* every
 *     writable bind so that a writable parent can never re-expose them.
 */
import { mkdirSync } from "node:fs";
import { realpathSync, existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const SANDBOX_MODES = ["on", "offline", "off", "status"] as const;
export type SandboxMode = (typeof SANDBOX_MODES)[number];
export type ActiveSandboxMode = Extract<SandboxMode, "on" | "offline">;

/** Home roots that stay writable when the session cwd is `$HOME` itself (rule #2). */
export const DEFAULT_HOME_WRITABLE_ROOTS = ["projects", "tmp", "ppt-master", "campus-net"] as const;

/** Read-only control planes; re-bound after writable roots (rule #3/#4). */
export const DEFAULT_SENSITIVE_ROOTS = [
  "~/.pi/agent",
  "~/.pi/knowledge",
  "~/.pi/vendor",
  "~/.config/cortexkit",
  "/etc/nixos",
] as const;

/** Credential material hidden inside the sandbox (appended last). */
export const DEFAULT_CREDENTIAL_DIRS = [
  "~/.ssh",
  "~/.gnupg",
  "~/.config/magpie",
  "~/.aws",
  "~/.kube",
  // Cold snapshots and Magic Context dumps carry auth.json copies and full
  // conversation history, so they are as sensitive as the live files.
  "~/.pi/agent/backups",
] as const;
export const DEFAULT_CREDENTIAL_FILES = ["~/.pi/agent/auth.json", "~/.pi/agent/models.json", "~/.pi/agent/models-store.json"] as const;

/**
 * Credential files that exist under generated names (rotated backups, export
 * dumps). Masking only the canonical path leaks every copy beside it, so the
 * builder expands these globs against the real directory listing.
 */
export const DEFAULT_CREDENTIAL_PATTERNS = [
  "~/.pi/agent/auth.json.*",
  "~/.pi/agent/models.json.bak*",
  "~/.pi/agent/*.bak-*",
  "~/.pi/agent/auth*.json",
] as const;

/** Host system trees reused read-only. */
export const DEFAULT_SYSTEM_READ_ONLY = ["/nix", "/run/current-system", "/etc", "/bin", "/usr"] as const;

/** Roots a session cwd may never unlock (rule #4 guard). */
export const DEFAULT_SYSTEM_PROTECTED_PREFIXES = [
  "/nix",
  "/etc",
  "/usr",
  "/bin",
  "/boot",
  "/run",
  "/mnt",
  "/proc",
  "/sys",
  "/dev",
] as const;

export const DNS_MOUNT = "/run/systemd/resolve";
export const NIX_DAEMON_SOCKET = "/nix/var/nix/daemon-socket";
export const SANDBOX_CACHE_DIRNAME = ".sandbox-cache";

export const SENSITIVE_CWD_NOTICE =
  "当前位于敏感配置目录，bwrap 沙箱保持只读；如需修改请执行 /sandbox off";

export interface SandboxScope {
  /** realpath-normalised session cwd. */
  cwd: string;
  /** Absolute writable roots derived only from the session cwd / git root. */
  writableRoots: string[];
  /** `$HOME`-relative writable roots (only when the session cwd is `$HOME`). */
  homeWritableRoots: string[];
  /** True when the session cwd sits inside a sensitive control plane. */
  sensitive: boolean;
  /** Human readable reason when writable roots were withheld. */
  warning?: string;
}

export interface BuildSandboxOptions {
  /** Pi session cwd (`ctx.cwd`). The only source of writable roots. */
  sessionCwd: string;
  /** `exec_command({ workdir })` — used for `--chdir` only. */
  workdir?: string;
  /** Defaults to `"on"`. */
  mode?: SandboxMode;
  home?: string;
  bwrapBin?: string;
  /** Optional pre-computed git root of the session cwd. */
  gitRoot?: string | null;
  /** Injectable IO so tests stay deterministic. */
  exists?: (path: string) => boolean;
  realpath?: (path: string) => string;
  homeWritableRoots?: readonly string[];
  sensitiveRoots?: readonly string[];
  credentialDirs?: readonly string[];
  credentialFiles?: readonly string[];
  /** Glob patterns (one path segment) expanded against the real directory listing. */
  credentialPatterns?: readonly string[];
  /** Injectable directory listing for the credential globs. */
  listDir?: (dir: string) => string[];
  systemReadOnly?: readonly string[];
  systemProtectedPrefixes?: readonly string[];
}

export interface SandboxPlan {
  mode: SandboxMode;
  /** Whether this plan spawns bwrap at all. */
  enabled: boolean;
  bin: string;
  args: string[];
  cwd: string;
  chdir: string;
  writableRoots: string[];
  homeWritableRoots: string[];
  readOnlyRoots: string[];
  maskedPaths: string[];
  sensitive: boolean;
  warning?: string;
}

function toAbsolute(raw: string, home: string): string {
  if (raw === "~") return home;
  if (raw.startsWith("~/")) return join(home, raw.slice(2));
  return raw;
}

/** True when `child` is `parent` or lives underneath it (path-component aware). */
export function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

function stripTrailingSlash(value: string): string {
  return value.length > 1 && value.endsWith("/") ? value.slice(0, -1) : value;
}

/** Translate a single path-segment glob (*, ?) into an anchored RegExp. */
function globToRegExp(pattern: string): RegExp {
  let source = "";
  for (const char of pattern) {
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + source + "$");
}

/**
 * Decide the writable scope from the session cwd alone.
 *
 * Rules (plan §4.2):
 *   1. writable root comes from the realpath'd `sessionCwd` (or a validated git
 *      root), never from `workdir`.
 *   2. `sessionCwd === $HOME` keeps `$HOME` read-only, only whitelisted existing
 *      work roots become writable.
 *   3. `sessionCwd` inside `/etc/nixos`, `~/.pi/agent`, ... stays read-only.
 *   4. ordinary project directories become writable.
 */
export function resolveSandboxScope(options: BuildSandboxOptions): SandboxScope {
  const exists = options.exists ?? existsSync;
  const realpath = options.realpath ?? ((path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  });
  const home = stripTrailingSlash(realpath(resolve(options.home ?? homedir())));
  const cwd = stripTrailingSlash(realpath(resolve(options.sessionCwd)));
  const sensitiveRoots = (options.sensitiveRoots ?? DEFAULT_SENSITIVE_ROOTS).map((entry) =>
    stripTrailingSlash(realpath(resolve(toAbsolute(entry, home))))
  );
  const protectedPrefixes = (options.systemProtectedPrefixes ?? DEFAULT_SYSTEM_PROTECTED_PREFIXES).map(stripTrailingSlash);

  const homeRelativeRoots = (options.homeWritableRoots ?? DEFAULT_HOME_WRITABLE_ROOTS)
    .map((entry) => stripTrailingSlash(join(home, entry)))
    .filter((entry) => exists(entry));

  const readOnly = (opts: { warning?: string; keepHomeRoots?: boolean; sensitive?: boolean } = {}): SandboxScope => ({
    cwd,
    writableRoots: [],
    homeWritableRoots: opts.keepHomeRoots ? homeRelativeRoots : [],
    sensitive: opts.sensitive ?? true,
    warning: opts.warning,
  });

  // Rule #2: `$HOME` stays read-only; only existing whitelisted work roots unlock.
  // `$HOME` is not a "sensitive config directory", so no startup notice is due.
  if (cwd === home) return readOnly({ keepHomeRoots: true, sensitive: false });
  if (sensitiveRoots.some((root) => isWithin(root, cwd))) return readOnly({ warning: SENSITIVE_CWD_NOTICE });
  // A cwd that contains $HOME (or `/`) must never be unlocked: the writable bind
  // would shadow the read-only home layer mounted before it.
  if (isWithin(cwd, home)) return readOnly();
  if (protectedPrefixes.some((prefix) => isWithin(prefix, cwd))) return readOnly();

  let root = cwd;
  const gitRoot = options.gitRoot ? stripTrailingSlash(realpath(resolve(options.gitRoot))) : undefined;
  if (
    gitRoot &&
    gitRoot !== cwd &&
    isWithin(gitRoot, cwd) &&
    gitRoot !== home &&
    !isWithin(gitRoot, home) &&
    !sensitiveRoots.some((entry) => isWithin(entry, gitRoot)) &&
    !protectedPrefixes.some((prefix) => isWithin(prefix, gitRoot))
  ) {
    root = gitRoot;
  }

  return { cwd, writableRoots: [root], homeWritableRoots: [], sensitive: false };
}

/**
 * Build the full bwrap plan. Pure with respect to the injected predicates: the
 * only side effect free inputs are the option bag plus `exists`/`realpath`.
 */
export function buildSandboxPlan(options: BuildSandboxOptions): SandboxPlan {
  const exists = options.exists ?? existsSync;
  const listDir = options.listDir ?? ((dir: string) => readdirSync(dir));
  const realpath = options.realpath ?? ((path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  });
  const home = stripTrailingSlash(realpath(resolve(options.home ?? homedir())));
  const mode = options.mode ?? "on";
  const scope = resolveSandboxScope({ ...options, home, exists, realpath });
  const bwrapBin = options.bwrapBin ?? "bwrap";
  const enabled = mode === "on" || mode === "offline";
  const chdir = stripTrailingSlash(resolve(scope.cwd, options.workdir && options.workdir.trim() ? options.workdir : "."));

  const readOnlyRoots: string[] = [];
  const maskedPaths: string[] = [];
  const args: string[] = [];

  const bindRo = (target: string) => {
    if (!exists(target)) return;
    args.push("--ro-bind", target, target);
    readOnlyRoots.push(target);
  };

  if (enabled) {
    args.push("--die-with-parent");
    if (mode === "offline") args.push("--unshare-net");

    // Host toolchain, read-only.
    for (const root of options.systemReadOnly ?? DEFAULT_SYSTEM_READ_ONLY) bindRo(root);

    // NixOS resolvconf usually symlinks into this directory; without it `on`
    // mode loses DNS because /etc stays readable but the target is missing.
    bindRo(DNS_MOUNT);

    // Nix daemon socket: enables `nix build` / `nix eval`, not `nixos-rebuild switch`.
    if (exists(NIX_DAEMON_SOCKET)) {
      args.push("--bind", NIX_DAEMON_SOCKET, NIX_DAEMON_SOCKET);
      readOnlyRoots.push(NIX_DAEMON_SOCKET);
    }

    // Pseudo filesystems and scratch space.
    args.push("--dev", "/dev", "--proc", "/proc");
    if (exists("/tmp")) args.push("--bind", "/tmp", "/tmp");

    // Home directory base layer: read-only first, writable overlays afterwards.
    args.push("--ro-bind", home, home);
    readOnlyRoots.push(home);
  }

  const writable: string[] = [];
  if (enabled) {
    for (const root of scope.homeWritableRoots) {
      if (writable.includes(root)) continue;
      args.push("--bind", root, root);
      writable.push(root);
    }
    const homeTmp = join(home, "tmp");
    if (exists(homeTmp) && !writable.includes(homeTmp)) {
      args.push("--bind", homeTmp, homeTmp);
      writable.push(homeTmp);
    }

    // Sandbox-local cache root so nix/uv/npm/pytest never hit `$HOME/.cache`.
    const cacheBase = exists(homeTmp) ? homeTmp : "/tmp";
    args.push("--setenv", "XDG_CACHE_HOME", join(cacheBase, SANDBOX_CACHE_DIRNAME));

    for (const root of scope.writableRoots) {
      if (writable.includes(root)) continue;
      if (readOnlyRoots.includes(root)) continue;
      args.push("--bind", root, root);
      writable.push(root);
    }

    args.push("--chdir", chdir);

    // Read-only control planes — after every writable bind.
    for (const entry of options.sensitiveRoots ?? DEFAULT_SENSITIVE_ROOTS) {
      const target = stripTrailingSlash(realpath(resolve(toAbsolute(entry, home))));
      if (target === home || !exists(target)) continue;
      if (readOnlyRoots.includes(target)) continue;
      args.push("--ro-bind", target, target);
      readOnlyRoots.push(target);
    }

    // Credential concealment — strictly last.
    for (const entry of options.credentialDirs ?? DEFAULT_CREDENTIAL_DIRS) {
      const target = stripTrailingSlash(realpath(resolve(toAbsolute(entry, home))));
      if (!exists(target)) continue;
      args.push("--tmpfs", target);
      maskedPaths.push(target);
    }
    for (const entry of options.credentialFiles ?? DEFAULT_CREDENTIAL_FILES) {
      const target = stripTrailingSlash(resolve(toAbsolute(entry, home)));
      if (!exists(target)) continue;
      args.push("--ro-bind", "/dev/null", target);
      maskedPaths.push(target);
    }
    for (const pattern of options.credentialPatterns ?? DEFAULT_CREDENTIAL_PATTERNS) {
      const expanded = resolve(toAbsolute(pattern, home));
      const dir = resolve(expanded, "..");
      const matcher = globToRegExp(expanded.slice(dir.length + 1));
      let names: string[] = [];
      try {
        names = listDir(dir);
      } catch {
        continue;
      }
      for (const name of names.sort()) {
        if (!matcher.test(name)) continue;
        const target = join(dir, name);
        if (!exists(target) || maskedPaths.includes(target)) continue;
        args.push("--ro-bind", "/dev/null", target);
        maskedPaths.push(target);
      }
    }
  }

  return {
    mode,
    enabled,
    bin: bwrapBin,
    args,
    cwd: scope.cwd,
    chdir,
    writableRoots: writable,
    homeWritableRoots: [...scope.homeWritableRoots],
    readOnlyRoots,
    maskedPaths,
    sensitive: scope.sensitive,
    warning: scope.warning,
  };
}

/** Argument array only — the deliverable API from plan §4.2. */
export function buildBwrapArgs(options: BuildSandboxOptions): string[] {
  return buildSandboxPlan(options).args;
}

export interface WrapCommandOptions extends BuildSandboxOptions {
  shell: string;
  shellArgs?: readonly string[];
}

export interface WrappedCommand {
  bin: string;
  argv: string[];
  sandboxed: boolean;
  plan: SandboxPlan;
}

/** Wrap `shell ...args` in bwrap (or pass through when the sandbox is off). */
export function wrapCommand(options: WrapCommandOptions): WrappedCommand {
  const plan = buildSandboxPlan(options);
  const shellArgs = [...(options.shellArgs ?? ["-c"])];
  if (!plan.enabled) return { bin: options.shell, argv: [options.shell, ...shellArgs], sandboxed: false, plan };
  return { bin: plan.bin, argv: [...plan.args, options.shell, ...shellArgs], sandboxed: true, plan };
}

/**
 * Create the directories the argument table binds/points at
 * (`--bind` destinations under the sandbox plus the `XDG_CACHE_HOME` root).
 * Best effort: bwrap itself would fail with ENOENT on a missing bind source.
 */
export function prepareSandboxDirs(
  plan: SandboxPlan,
  options: { mkdir?: (path: string) => void; exists?: (path: string) => boolean } = {},
): void {
  if (!plan.enabled) return;
  const mkdir = options.mkdir ?? ((path: string) => { mkdirSync(path, { recursive: true }); });
  const exists = options.exists ?? existsSync;
  const ensure = (path: string | undefined) => {
    if (!path || !path.startsWith("/")) return;
    if (exists(path)) return;
    try { mkdir(path); } catch { /* cache directories are best effort */ }
  };
  for (let index = 0; index + 2 < plan.args.length; index += 1) {
    if (plan.args[index] !== "--bind") continue;
    ensure(plan.args[index + 1]);
  }
  for (let index = 0; index + 2 < plan.args.length; index += 1) {
    if (plan.args[index] !== "--setenv" || plan.args[index + 1] !== "XDG_CACHE_HOME") continue;
    ensure(plan.args[index + 2]);
  }
}

/** Human readable plan summary for `/sandbox status`. */
export function describeBwrapPlan(plan: SandboxPlan): string[] {
  const lines: string[] = [];
  if (!plan.enabled) return lines;
  lines.push(`  bwrap mode: ${plan.mode}${plan.mode === "offline" ? " (--unshare-net)" : ""}`);
  lines.push(`  session cwd: ${plan.cwd}${plan.sensitive ? " (sensitive: read-only)" : ""}`);
  lines.push(`  chdir: ${plan.chdir}`);
  lines.push(`  writable roots (${plan.writableRoots.length || 0}):`);
  for (const root of plan.writableRoots) lines.push(`    + ${root}`);
  lines.push("  read-only: " + (plan.readOnlyRoots.length ? plan.readOnlyRoots.join(", ") : "(none)"));
  lines.push("  masked credentials: " + (plan.maskedPaths.length ? plan.maskedPaths.join(", ") : "(none)"));
  if (plan.warning) lines.push(`  notice: ${plan.warning}`);
  return lines;
}

/** `/mnt` is intentionally absent from the table: assert it in tests. */
export const NEVER_MOUNTED_PREFIXES = ["/mnt"] as const;

export function normalizeMode(raw: string | undefined): SandboxMode | undefined {
  const value = raw?.trim().toLowerCase();
  if (!value) return undefined;
  if (value === "protect-sensitive") return "on";
  return (SANDBOX_MODES as readonly string[]).includes(value) ? (value as SandboxMode) : undefined;
}
