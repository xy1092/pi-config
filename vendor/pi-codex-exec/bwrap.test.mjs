/**
 * Unit + behavioural tests for the Linux bwrap backend (`bwrap-core.ts`).
 *
 * Run with: node --test ~/.pi/agent/vendor/pi-codex-exec/bwrap.test.mjs
 * Real-bwrap cases skip themselves when no usable `bwrap` binary is found.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  DEFAULT_SENSITIVE_ROOTS,
  NEVER_MOUNTED_PREFIXES,
  SENSITIVE_CWD_NOTICE,
  buildBwrapArgs,
  buildSandboxPlan,
  describeBwrapPlan,
  isWithin,
  prepareSandboxDirs,
  wrapCommand,
} from "./bwrap-core.ts";

const HOME = "/home/tester";
const FIXTURE_PATHS = [
  HOME,
  `${HOME}/tmp`,
  `${HOME}/projects`,
  `${HOME}/projects/demo`,
  `${HOME}/projects/demo/src`,
  `${HOME}/ppt-master`,
  "/nix",
  "/run/current-system",
  "/etc",
  "/bin",
  "/usr",
  "/tmp",
  "/nix/var/nix/daemon-socket",
  "/etc/nixos",
  "/etc/nixos/modules",
  `${HOME}/.pi/agent`,
  `${HOME}/.pi/agent/extensions`,
  `${HOME}/.pi/agent/auth.json`,
  `${HOME}/.pi/knowledge`,
  `${HOME}/.pi/vendor`,
  `${HOME}/.config/cortexkit`,
  `${HOME}/.ssh`,
  `${HOME}/.aws`,
];

/** Deterministic filesystem stand-in: only listed paths (and their ancestors) exist. */
function fakeFs(paths = FIXTURE_PATHS) {
  const known = new Set();
  for (const raw of paths) {
    let current = raw;
    while (current && current !== "/") {
      known.add(current);
      current = current.slice(0, current.lastIndexOf("/")) || "/";
    }
    known.add("/");
  }
  return { exists: (path) => known.has(path), realpath: (path) => path, known };
}

function options(overrides = {}, extraPaths) {
  const fs = fakeFs(extraPaths ? [...FIXTURE_PATHS, ...extraPaths] : FIXTURE_PATHS);
  return { sessionCwd: `${HOME}/projects/demo`, home: HOME, exists: fs.exists, realpath: fs.realpath, ...overrides };
}

/** Index of `pair` (two consecutive argv entries) or -1. */
function indexOfPair(args, first, second) {
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] === first && args[index + 1] === second) return index;
  }
  return -1;
}

function bindTargets(args, option) {
  const targets = [];
  for (let index = 0; index < args.length - 1; index += 1) {
    if (args[index] !== option) continue;
    targets.push(args[index + 1]);
  }
  return targets;
}

// ── Rule #1: workdir can never widen the sandbox ─────────────────────────────

test("rule 1: exec workdir='/etc/nixos' only moves --chdir and never adds a writable bind", () => {
  const args = buildBwrapArgs(options({ workdir: "/etc/nixos" }));
  assert.equal(indexOfPair(args, "--chdir", "/etc/nixos") >= 0, true);
  assert.equal(bindTargets(args, "--bind").includes("/etc/nixos"), false);
  const plan = buildSandboxPlan(options({ workdir: "/etc/nixos" }));
  assert.deepEqual(scopeBinds(plan), [`${HOME}/projects/demo`]);
});

/** Writable binds that are fixed by the mount table rather than by the session cwd. */
const FIXED_WRITABLE = ["/tmp", "/nix/var/nix/daemon-socket", `${HOME}/tmp`];

function scopeBinds(plan) {
  return bindTargets(plan.args, "--bind").filter((target) => !FIXED_WRITABLE.includes(target));
}

test("rule 1: workdir='~' or an absolute home path cannot unlock $HOME", () => {
  for (const workdir of [HOME, `${HOME}/.pi/agent`, "/"]) {
    const plan = buildSandboxPlan(options({ workdir }));
    assert.deepEqual(scopeBinds(plan), [`${HOME}/projects/demo`], `workdir ${workdir} must not widen the writable roots`);
    assert.equal(indexOfPair(plan.args, "--ro-bind", HOME) >= 0, true, "$HOME must stay a read-only layer");
  }
});

test("rule 1: relative workdir stays relative to the session cwd", () => {
  const plan = buildSandboxPlan(options({ workdir: "src" }));
  assert.equal(plan.chdir, `${HOME}/projects/demo/src`);
  assert.deepEqual(scopeBinds(plan), [`${HOME}/projects/demo`]);
});

// ── Rule #2: $HOME sessions ──────────────────────────────────────────────────

test("rule 2: sessionCwd=$HOME keeps home read-only and only unlocks existing whitelisted roots", () => {
  const plan = buildSandboxPlan(options({ sessionCwd: HOME }));
  const binds = bindTargets(plan.args, "--bind");
  assert.equal(binds.includes(HOME), false);
  assert.equal(indexOfPair(plan.args, "--ro-bind", HOME) >= 0, true);
  for (const name of ["projects", "tmp", "ppt-master"]) {
    assert.equal(binds.includes(`${HOME}/${name}`), true, `${name} should be writable`);
  }
  // `~/campus-net` is absent from the fixture and must not be invented.
  assert.equal(binds.includes(`${HOME}/campus-net`), false);
});

test("rule 2: missing whitelisted roots are skipped instead of failing the sandbox", () => {
  const plan = buildSandboxPlan(options({ sessionCwd: HOME }, ["/x-only"]));
  assert.equal(plan.writableRoots.includes(`${HOME}/campus-net`), false);
});

// ── Rule #3: sensitive control planes ────────────────────────────────────────

test("rule 3: sessionCwd inside /etc/nixos or ~/.pi/agent stays read-only with a notice", () => {
  for (const sessionCwd of ["/etc/nixos", "/etc/nixos/modules", `${HOME}/.pi/agent`, `${HOME}/.pi/agent/extensions`]) {
    const plan = buildSandboxPlan(options({ sessionCwd }));
    assert.equal(plan.sensitive, true, `${sessionCwd} should be flagged sensitive`);
    assert.equal(plan.warning, SENSITIVE_CWD_NOTICE);
    assert.equal(bindTargets(plan.args, "--bind").includes(sessionCwd), false, `${sessionCwd} must stay read-only`);
    assert.equal(bindTargets(plan.args, "--bind").includes("/etc/nixos"), false);
  }
});

test("rule 3: every sensitive root is re-bound read-only after the writable roots", () => {
  const plan = buildSandboxPlan(options({ sessionCwd: `${HOME}/.pi` }));
  const writable = bindTargets(plan.args, "--bind");
  const readonly = bindTargets(plan.args, "--ro-bind");
  for (const entry of DEFAULT_SENSITIVE_ROOTS) {
    const target = entry.startsWith("~/") ? join(HOME, entry.slice(2)) : entry;
    if (!plan.args.includes(target)) continue;
    assert.equal(readonly.includes(target), true, `${target} must be a read-only bind`);
  }
  const lastWritable = plan.args.lastIndexOf("--bind");
  const firstSensitive = plan.args.indexOf("--ro-bind", plan.args.indexOf("--chdir"));
  assert.equal(firstSensitive > lastWritable, true, "control planes must follow the writable binds");
  assert.equal(writable.includes(`${HOME}/.pi/agent`), false);
});

// ── Rule #4: ordinary project directories ────────────────────────────────────

test("rule 4: a project cwd (or its non-home git root) becomes writable", () => {
  const plan = buildSandboxPlan(options());
  assert.deepEqual(scopeBinds(plan), [`${HOME}/projects/demo`]);
  assert.equal(indexOfPair(plan.args, "--bind", `${HOME}/projects/demo`) >= 0, true);

  const widened = buildSandboxPlan(options({ sessionCwd: `${HOME}/projects/demo/src`, gitRoot: `${HOME}/projects/demo` }));
  assert.equal(widened.writableRoots.includes(`${HOME}/projects/demo`), true);

  const homeRepo = buildSandboxPlan(options({ sessionCwd: `${HOME}/projects/demo/src`, gitRoot: HOME }));
  assert.equal(homeRepo.writableRoots.includes(HOME), false, "a $HOME git root must never be unlocked");
});

// ── Mount table ──────────────────────────────────────────────────────────────

test("mount table: lifecycle, pseudo filesystems and read-only host toolchain", () => {
  const args = buildBwrapArgs(options());
  assert.equal(args[0], "--die-with-parent");
  assert.equal(indexOfPair(args, "--dev", "/dev") >= 0, true);
  assert.equal(indexOfPair(args, "--proc", "/proc") >= 0, true);
  assert.equal(indexOfPair(args, "--bind", "/tmp") >= 0, true);
  for (const target of ["/nix", "/run/current-system", "/etc", "/bin", "/usr"]) {
    assert.equal(indexOfPair(args, "--ro-bind", target) >= 0, true, `${target} should be read-only bound`);
  }
  assert.equal(indexOfPair(args, "--bind", "/nix/var/nix/daemon-socket") >= 0, true);
  assert.equal(args.includes("--new-session"), false, "tty mode must not add --new-session");
});

test("mount table: /mnt is never mounted (external Windows disks stay invisible)", () => {
  for (const mode of ["on", "offline"]) {
    const args = buildBwrapArgs(options({ mode, sessionCwd: HOME }));
    for (const prefix of NEVER_MOUNTED_PREFIXES) {
      assert.equal(args.some((arg) => arg === prefix || arg.startsWith(prefix + "/")), false, `mode ${mode} must not mount ${prefix}`);
    }
  }
});

test("mount table: NixOS DNS directory is bound only when present", () => {
  const withDns = buildBwrapArgs(options({}, ["/run/systemd/resolve"]));
  assert.equal(indexOfPair(withDns, "--ro-bind", "/run/systemd/resolve") >= 0, true);
  const withoutDns = buildBwrapArgs(options());
  assert.equal(withoutDns.some((arg) => arg.includes("/run/systemd/resolve")), false);
});

test("mount table: XDG_CACHE_HOME points at a writable sandbox cache", () => {
  const args = buildBwrapArgs(options());
  assert.equal(indexOfPair(args, "--setenv", "XDG_CACHE_HOME") >= 0, true);
  assert.equal(args[args.indexOf("--setenv") + 2], `${HOME}/tmp/.sandbox-cache`);

  const noHomeTmpFs = fakeFs(FIXTURE_PATHS.filter((entry) => entry !== `${HOME}/tmp`));
  const fallback = buildBwrapArgs({
    sessionCwd: `${HOME}/projects/demo`,
    home: HOME,
    exists: noHomeTmpFs.exists,
    realpath: noHomeTmpFs.realpath,
  });
  assert.equal(fallback[fallback.indexOf("--setenv") + 2], "/tmp/.sandbox-cache");
});

test("mount table: offline mode adds --unshare-net and on mode does not", () => {
  assert.equal(buildBwrapArgs(options({ mode: "offline" })).includes("--unshare-net"), true);
  assert.equal(buildBwrapArgs(options({ mode: "on" })).includes("--unshare-net"), false);
  assert.equal(buildBwrapArgs(options({ mode: "on" })).includes("--die-with-parent"), true);
});

test("mount table: credentials are masked after every writable bind", () => {
  const args = buildBwrapArgs(options({ sessionCwd: `${HOME}/.pi` }));
  const lastWritableBind = args.lastIndexOf("--bind");
  const firstTmpfs = args.indexOf("--tmpfs");
  const nullMask = indexOfPair(args, "--ro-bind", "/dev/null");
  assert.equal(firstTmpfs > lastWritableBind, true, "--tmpfs masks must follow all --bind entries");
  assert.equal(nullMask > lastWritableBind, true, "credential file masks must follow all --bind entries");
  assert.equal(indexOfPair(args, "--tmpfs", `${HOME}/.ssh`) >= 0, true);
  assert.equal(indexOfPair(args, "--tmpfs", `${HOME}/.aws`) >= 0, true);
  assert.equal(args[nullMask + 2], `${HOME}/.pi/agent/auth.json`);
  // Nothing after the credential block may re-expose a writable bind.
  assert.equal(args.indexOf("--bind", nullMask), -1);
});

test("credentials: absent ~/.gnupg / ~/.kube are not fabricated", () => {
  const plan = buildSandboxPlan(options());
  assert.equal(plan.maskedPaths.includes(`${HOME}/.gnupg`), false);
  assert.equal(plan.maskedPaths.includes(`${HOME}/.kube`), false);
  assert.equal(plan.maskedPaths.includes(`${HOME}/.ssh`), true);
});

test("modes: off/status produce no bwrap arguments", () => {
  for (const mode of ["off", "status"]) {
    const plan = buildSandboxPlan(options({ mode }));
    assert.equal(plan.enabled, false, `mode ${mode} should not sandbox`);
    assert.deepEqual(plan.args, []);
    assert.equal(plan.chdir, `${HOME}/projects/demo`);
    assert.deepEqual(describeBwrapPlan(plan), []);
  }
});

test("wrapCommand prefixes the shell with bwrap and still appends shell args", () => {
  const wrapped = wrapCommand({ ...options(), shell: "/run/current-system/sw/bin/bash", shellArgs: ["-c", "echo hi"] });
  assert.equal(wrapped.sandboxed, true);
  assert.equal(wrapped.bin, "bwrap");
  assert.deepEqual(wrapped.argv.slice(-3), ["/run/current-system/sw/bin/bash", "-c", "echo hi"]);
  assert.equal(wrapped.argv[0], "--die-with-parent");

  const plain = wrapCommand({ ...options({ mode: "off" }), shell: "bash", shellArgs: ["-c", "echo hi"] });
  assert.equal(plain.sandboxed, false);
  assert.deepEqual(plain.argv, ["bash", "-c", "echo hi"]);
});

test("prepareSandboxDirs creates the cache root and never touches read-only paths", () => {
  const plan = buildSandboxPlan(options({}, []));
  const created = [];
  const existing = new Set(FIXTURE_PATHS);
  prepareSandboxDirs(plan, {
    exists: (path) => existing.has(path),
    mkdir: (path) => { created.push(path); existing.add(path); },
  });
  assert.ok(created.includes(`${HOME}/tmp/.sandbox-cache`));
  assert.equal(created.some((path) => path.startsWith("/etc") || path.startsWith("/nix")), false);
});

test("describeBwrapPlan summarises writable roots, chdir and masking", () => {
  const text = describeBwrapPlan(buildSandboxPlan(options({ mode: "offline" }))).join("\n");
  assert.match(text, /bwrap mode: offline \(--unshare-net\)/);
  assert.match(text, /chdir: \/home\/tester\/projects\/demo/);
  assert.match(text, /writable roots/);
  assert.match(text, /masked credentials: .*\.ssh/);
});

test("credential patterns mask rotated backups beside the canonical file", () => {
  const plan = buildSandboxPlan(options({
    credentialFiles: [`${HOME}/.pi/agent/auth.json`],
    credentialPatterns: [`${HOME}/.pi/agent/auth.json.*`, `${HOME}/.pi/agent/*.bak-*`],
    listDir: (dir) => {
      if (dir !== `${HOME}/.pi/agent`) return [];
      return ["auth.json", "auth.json.bak-pre-rename", "models.json.bak-200k", "settings.json"];
    },
    exists: () => true,
  }));
  const masked = plan.maskedPaths;
  assert.ok(masked.includes(`${HOME}/.pi/agent/auth.json.bak-pre-rename`), "rotated auth backup must be masked");
  assert.ok(masked.includes(`${HOME}/.pi/agent/models.json.bak-200k`), "rotated models backup must be masked");
  assert.equal(masked.includes(`${HOME}/.pi/agent/settings.json`), false, "unrelated files stay readable");

  const lastBind = plan.args.lastIndexOf("--bind");
  const firstMask = plan.args.findIndex((arg) => arg === "--tmpfs");
  assert.ok(firstMask > lastBind, "credential masking must follow every writable bind");
});

test("the shipped credential list covers the canonical secret files", () => {
  const plan = buildSandboxPlan(options({ listDir: (dir) => (dir === `${HOME}/.pi/agent` ? [] : []), exists: () => true }));
  for (const path of [`${HOME}/.pi/agent/auth.json`, `${HOME}/.pi/agent/models.json`]) {
    assert.ok(plan.maskedPaths.includes(path), `${path} must be masked by default`);
  }
});

test("isWithin is path-component aware", () => {
  assert.equal(isWithin("/a/b", "/a/b/c"), true);
  assert.equal(isWithin("/a/b", "/a/bc"), false);
  assert.equal(isWithin("/a/b", "/a/b"), true);
});

// ── Real bwrap behaviour ─────────────────────────────────────────────────────

function which(command) {
  for (const dir of (process.env.PATH ?? "").split(":")) {
    if (!dir) continue;
    const candidate = join(dir, command);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function findBwrap() {
  const candidates = [];
  if (process.env.PI_CODEX_EXEC_BWRAP) candidates.push(process.env.PI_CODEX_EXEC_BWRAP);
  const onPath = which("bwrap");
  if (onPath) candidates.push(onPath);
  try {
    for (const entry of readdirSync("/nix/store")) {
      if (/^[a-z0-9]+-bubblewrap-\d/.test(entry)) candidates.push(join("/nix/store", entry, "bin", "bwrap"));
    }
  } catch { /* not NixOS */ }
  for (const candidate of candidates) {
    if (!candidate.includes("/") || !existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status === 0 && /bubblewrap/i.test(probe.stdout ?? "")) return realpathSync(candidate);
  }
  return undefined;
}

const BWRAP = findBwrap();
const realSkip = process.platform !== "linux" ? "linux-only" : BWRAP ? false : "bwrap not available";

/** Run a shell command inside the sandbox described by `opts`. */
function runSandboxed(opts, cmd, { timeout = 30_000 } = {}) {
  const plan = buildSandboxPlan({ bwrapBin: BWRAP, ...opts });
  assert.equal(plan.enabled, true);
  prepareSandboxDirs(plan, {});
  const result = spawnSync(BWRAP, [...plan.args, "/run/current-system/sw/bin/bash", "-c", cmd], {
    encoding: "utf8",
    timeout,
    env: { ...process.env, PATH: "/run/current-system/sw/bin:/etc/profiles/per-user/xy/bin" },
  });
  return result;
}

test("real: session cwd writes succeed but ~/.pi/agent and /etc/nixos stay read-only", { skip: realSkip }, () => {
  const realHome = process.env.HOME;
  const cwd = mkdtempSync(join(tmpdir(), "bwrap-probe-"));
  try {
    const result = runSandboxed({ sessionCwd: cwd }, [
      "cd \"$PWD\"",
      "touch ok.txt && echo writable-ok",
      `touch ${realHome}/.pi/agent/should-fail 2>/dev/null; echo agent_rc=$?`,
      "touch /etc/nixos/should-fail 2>/dev/null; echo etc_rc=$?",
      "test -w /etc/nixos && echo etc_mount_writable || echo etc_mount_readonly",
      `test -w ${realHome}/.pi/agent && echo agent_mount_writable || echo agent_mount_readonly`,
      `ls ${realHome}/.ssh 2>/dev/null | wc -l`,
      `head -c 64 ${realHome}/.pi/agent/auth.json 2>/dev/null | wc -c`,
      "pwd",
    ].join("; "));
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /writable-ok/);
    assert.match(result.stdout, /agent_rc=[12]/);
    assert.match(result.stdout, /etc_rc=[12]/);
    assert.match(result.stdout, /etc_mount_readonly/);
    assert.match(result.stdout, /agent_mount_readonly/);
    assert.equal(existsSync(join(cwd, "ok.txt")), true);
    assert.equal(existsSync("/etc/nixos/should-fail"), false);
    const lines = result.stdout.trim().split("\n");
    assert.equal(lines[lines.length - 1], cwd, "--chdir should land in the session cwd");
    // Credential masks: empty ~/.ssh (tmpfs) and unreadable auth.json (/dev/null bind).
    const masked = lines.filter((line) => /^\d+$/.test(line)).map(Number);
    assert.equal(masked[0], 0, "~/.ssh should be an empty tmpfs");
    assert.equal(masked[1], 0, "auth.json should read as empty");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("real: /mnt is invisible inside the sandbox", { skip: realSkip }, () => {
  const cwd = mkdtempSync(join(tmpdir(), "bwrap-mnt-"));
  try {
    const result = runSandboxed({ sessionCwd: cwd }, "ls /mnt; echo status=$?; ls /mnt 2>/dev/null | wc -l");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /status=[12]/);
    assert.match(result.stdout, /^0$/m);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("real: offline mode unshares the network namespace, on mode does not", { skip: realSkip }, () => {
  const cwd = mkdtempSync(join(tmpdir(), "bwrap-net-"));
  const probe = "readlink /proc/self/ns/net; grep -c '^ *[a-z0-9]*:' /proc/net/dev";
  try {
    const offline = runSandboxed({ sessionCwd: cwd, mode: "offline" }, probe);
    const online = runSandboxed({ sessionCwd: cwd, mode: "on" }, probe);
    assert.equal(offline.status, 0, offline.stderr);
    assert.equal(online.status, 0, online.stderr);
    const [offlineNs, offlineIfaces] = offline.stdout.trim().split("\n");
    const [onlineNs, onlineIfaces] = online.stdout.trim().split("\n");
    assert.notEqual(offlineNs, onlineNs, "offline must use a different netns");
    assert.equal(Number(offlineIfaces), 1, "offline should only see lo");
    assert.ok(Number(onlineIfaces) > 1, "on mode should see the host interfaces");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("real: nix eval works through the daemon socket bind", { skip: realSkip }, () => {
  const cwd = mkdtempSync(join(tmpdir(), "bwrap-nix-"));
  try {
    const result = runSandboxed({ sessionCwd: cwd }, "nix eval --expr '1 + 1' 2>&1 | tail -1", { timeout: 120_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /2/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("real: bwrap is required only for the behavioural cases (graceful skip)", () => {
  if (!BWRAP) {
    assert.equal(realSkip, "bwrap not available");
    return;
  }
  const version = execFileSync(BWRAP, ["--version"], { encoding: "utf8" }).trim();
  assert.match(version, /bubblewrap \d+\.\d+\.\d+/);
  writeFileSync(join(tmpdir(), "bwrap-probe-version.txt"), version);
});

test("rule 2: a $HOME session is read-only but is not flagged as a sensitive config dir", () => {
  const plan = buildSandboxPlan(options({ sessionCwd: HOME }));
  assert.equal(plan.sensitive, false);
  assert.equal(plan.warning, undefined);
  assert.equal(describeBwrapPlan(plan).some((line) => line.includes("sensitive: read-only")), false);
});
