# pi-config

> Personal production configuration, custom extensions, Linux sandbox patches, subagent roles, and verification suite for [Pi Coding Agent](https://pi.dev) (`1.7.0`) on NixOS.

[English](#english) | [简体中文](#简体中文)

---

<a id="english"></a>

## English

### Overview

This repository is the live `~/.pi/agent` configuration tree built for daily engineering on **NixOS (Flakes + Home Manager)**. It focuses on five design principles:

1. **Lean Tool Surface (`codemode.mode = "only"`)**: Routine file, web, and shell calls run through `codemode`, while rarely needed admin tools (`source_check`, `knowledge_*`) stay hidden until discovered via `searchTools()` / `describeTool()`.
2. **Two-Layer Shell Security**: Every shell command runs through a single-track PTY (`exec_command` via a NixOS-patched `pi-codex-exec`), compressed by `rtk`, gated by AST rules (`@gotgenes/pi-permission-system`), and isolated in a Linux `bubblewrap` (`bwrap`) sandbox.
3. **Three-Layer Prompt Separation**: Shared engineering rules (`AGENTS.md`), main-session harness contract (`APPEND_SYSTEM.md`), and per-turn personal preferences (`memory/RESIDENT.md`) are decoupled cleanly.
4. **Role-Scoped Subagents**: Five general-purpose roles (`explore`, `analyze`, `implement`, `review`, `lead`) with centralized model overrides in `settings.json` and compact parent-visible receipts.
5. **Verifiable Operations**: Read-only `pi-doctor.mjs`, 9 automated Node test suites (`scripts/run-tests.sh`), live runtime probing, local SQLite/Restic backups, and a zero-token self-optimization review loop.

> [!WARNING]
> **Platform Scope (NixOS Only)**: Core system-level features in this repository — especially the Linux `bubblewrap` (`bwrap`) sandbox, `pi-codex-exec` NixOS patches (`/nix/store`, `/etc/nixos`, Nix daemon socket, and default shell handling), `systemd` `agent-lab.slice` resource limits, and systemd user timers — are implemented and verified **exclusively on NixOS**. They have **not been tested on other Linux distributions, macOS, or Windows**; behavior, compatibility, and sandbox isolation guarantees outside NixOS cannot be assumed without your own adaptation and verification.

**Privacy & Secrets**: No credentials, API keys, `auth.json`, session histories, SQLite stores, or audit logs are stored in this repository (guarded by [`.gitignore`](.gitignore) and checked by [`scripts/pi-doctor.mjs`](scripts/pi-doctor.mjs)). Some scripts and paths contain host-specific NixOS defaults (such as `/home/xy` and local gateway ports) that should be adapted before reuse.

### Architecture at a Glance

```text
User / Pi TUI (inside systemd agent-lab.slice: 4G high / 6G max / 256 tasks)
 ├── Prompts & Memory
 │    ├── AGENTS.md                 (shared baseline for main + subagents)
 │    ├── APPEND_SYSTEM.md          (main-session harness & delegation rules)
 │    ├── memory/RESIDENT.md        (injected per turn via extensions/resident-memory.ts)
 │    └── Magic Context (0.49.87)   (compaction + memory + local ONNX embedding :19384)
 ├── Shell Execution Pipeline
 │    └── exec_command ─▶ rtk rewrite ─▶ pi-permission-system (AST gate) ─▶ bwrap sandbox
 │                                                                           └─ /full [on|off|status]
 ├── Subagent Fleet (pi-subagents)
 │    └── explore | analyze | implement | review | lead  (+ subagent-receipts & /sweep)
 └── Operations & Verification
      ├── scripts/pi-doctor.mjs     (read-only health & security audit)
      ├── scripts/run-tests.sh      (9 automated test files)
      └── systemd user timers       (daily insights, weekly signals, SQLite & Restic backups)
```

### Repository Structure

| Path | Description |
| --- | --- |
| [`settings.json`](settings.json) | Core Pi settings: `codemode`, compaction, retry, package pins, and centralized `subagents.agentOverrides`. |
| [`models.json`](models.json) | Model registry routed primarily through a local Magpie gateway (`http://127.0.0.1:3425/v1`) plus fallback providers. |
| [`AGENTS.md`](AGENTS.md) / [`APPEND_SYSTEM.md`](APPEND_SYSTEM.md) | Cross-agent engineering baseline and main-session contract. |
| [`memory/RESIDENT.md`](memory/RESIDENT.md) | Long-term operator preferences injected per turn within a character budget. |
| [`agents/`](agents/) | 5 active subagent role definitions (`explore`, `analyze`, `implement`, `review`, `lead`). |
| [`extensions/`](extensions/) | Custom TypeScript extensions (see table below) and `pi-permission-system` / `subagent` configs. |
| [`vendor/pi-codex-exec/`](vendor/pi-codex-exec/) | Managed patch queue (`0001`–`0005`) and Linux `bwrap` sandbox core + unit tests for `pi-codex-exec`. |
| [`vendor/pi-knowledge/`](vendor/pi-knowledge/) | Managed patches and baseline metadata for `pi-knowledge`. |
| [`magic-context-config/`](magic-context-config/) | Magic Context (`@cortexkit/pi-magic-context`) JSONC configuration. |
| [`prompts/`](prompts/) | Reusable slash prompt templates (`/delegate`, `/weekly-review`). |
| [`skills/`](skills/) | Local agent skills (`pi-workflow-notes`, `task-dispatcher`, `powerpoint`). |
| [`scripts/`](scripts/) | Daily launcher (`pi`), `pi-doctor.mjs`, test runner, Magic Context patch/upgrade scripts, insights/signals collectors, backup scripts, and systemd units. |
| [`docs/`](docs/) | Operational manuals (`pi-daily.md`, `pi-upgrade.md`, `insights.md`, `insights-policy.md`, etc.). |

### Custom Extensions

| Extension | Purpose |
| --- | --- |
| [`extensions/codemode-on-demand.ts`](extensions/codemode-on-demand.ts) | Wraps built-in CodeMode (`models: false`), hides heavy tools on demand, and keeps the prompt surface compact. |
| [`extensions/rtk.ts`](extensions/rtk.ts) | Rewrites `exec_command` / `bash` via `rtk rewrite` to save tokens on verbose CLI output (fails open if `rtk` is absent). |
| [`extensions/full-mode.ts`](extensions/full-mode.ts) | Interactive TUI command `/full [on\|off\|status]` chaining `/permission-system:auto-approve` and `/sandbox` for the current session only. |
| [`extensions/pi-safety/index.ts`](extensions/pi-safety/index.ts) | Takes per-project shadow snapshots before `write`/`edit` and provides undoable `/undo [list\|<index>\|last]`. |
| [`extensions/resident-memory.ts`](extensions/resident-memory.ts) | Strips comments/frontmatter from `memory/RESIDENT.md`, truncates on line boundaries, and exposes `/resident-memory [--show]`. |
| [`extensions/model-switch.ts`](extensions/model-switch.ts) | Quick model & thinking-level presets (`/use-fast`, `/use-balanced`, `/use-deep`, `/use-gpt`) plus `/agent-status`. |
| [`extensions/magpie-model-candidates/`](extensions/magpie-model-candidates/) | Model candidate selection and routing helpers for Magpie. |
| [`extensions/subagent-receipts.ts`](extensions/subagent-receipts.ts) | Projects bounded, structured launch/completion receipts for `pi-subagents` without mutating host metadata. |
| [`extensions/pi-sweep/index.ts`](extensions/pi-sweep/index.ts) | Multi-agent `/sweep` tool & command: fans out read-only `explore` runs and synthesizes findings via `analyze`. |
| [`extensions/magic-context-loader.ts`](extensions/magic-context-loader.ts) | Loads vendored `@cortexkit/pi-magic-context` with isolated storage/log paths (disable with `PI_MAGIC_CONTEXT_OFF=1`). |
| [`extensions/herdr-agent-state.ts`](extensions/herdr-agent-state.ts) | Reports live agent state (`working`/`blocked`/`idle`) over Unix socket when running inside Herdr. |

### Subagent Roles

Models are configured centrally in [`settings.json`](settings.json) under `subagents.agentOverrides`:

| Role | Tool Surface | Default Model | Responsibility |
| --- | --- | --- | --- |
| [`explore`](agents/explore.md) | Read-only + Web (no shell) | `magpie/auto/deepseek-v4.1-flash` | Fast codebase & lightweight web reconnaissance. |
| [`analyze`](agents/analyze.md) | Read-only + PTY Shell + Web | `magpie/auto/deepseek-v4-pro` | Deep log/code evidence analysis and architecture trade-offs. |
| [`implement`](agents/implement.md) | Read/Write + CodeMode + PTY + Web | `magpie/auto/deepseek-v4.1-flash` | Scoped implementation, debugging, and verification. |
| [`review`](agents/review.md) | Read-only + PTY Shell + Web | `magpie/group/gpt6.2sol` | Independent verification emitting machine-parsed `VERDICT: PASS\|FAIL\|BLOCKED`. |
| [`lead`](agents/lead.md) | Writer + Subagent (depth ≤ 2) | `magpie/group/gpt6.2sol` | Two-tier task decomposition delegating to `implement` and `explore`. |

### Security & Sandbox Model

1. **Pre-execution AST Gate (`@gotgenes/pi-permission-system`)**: Configured in [`extensions/pi-permission-system/config.json`](extensions/pi-permission-system/config.json). Guards sensitive writes (`~/.pi/agent`, `/etc/nixos`, `~/.config/magpie`, `~/.config/systemd/user`) and destructive commands (`rm -r*`, force-push, `git reset --hard`, `sudo`, `nixos-rebuild switch`, publish commands).
2. **OS Sandbox (`bubblewrap`, NixOS-tested only)**: Enforced inside `pi-codex-exec` via [`vendor/pi-codex-exec/bwrap-core.ts`](vendor/pi-codex-exec/bwrap-core.ts) and patch [`0004-linux-bwrap-sandbox.patch`](vendor/pi-codex-exec/0004-linux-bwrap-sandbox.patch). Masks credential files/backups, hides `/mnt`, mounts `~/.pi/agent` and `/etc/nixos` read-only, allows `nix build` / `nixos-rebuild build` via daemon socket, and refuses silent fallback if `bwrap` is missing. *(Mount layout and behavior are verified only on NixOS; untested on other Linux distributions and not applicable to macOS/Windows.)*
3. **Interactive Escape Hatch**: Run `/full` (or `/full on`) inside an idle interactive TUI session to enable auto-approve and disable `bwrap` for that session; run `/full off` to restore protections. Rejected automatically in headless/RPC mode.

### Quick Start & Adaptation

```bash
# 1. Clone into ~/.pi/agent (back up any existing config first)
git clone git@github.com:xy1092/pi-config.git "$HOME/.pi/agent"

# 2. Adapt host-specific paths & providers before first run:
#    - settings.json (local vendor path & models)
#    - models.json (replace Magpie localhost gateway or configure your own providers)
#    - extensions/subagent/config.json (defaultSessionDir)
#    - agents/*.md (subagentOnlyExtensions paths)

# 3. Install the systemd-sliced daily launcher & timers (optional, NixOS/Linux)
"$HOME/.pi/agent/scripts/install-pi-daily.sh"

# 4. Run diagnostics and the automated test suite
node "$HOME/.pi/agent/scripts/pi-doctor.mjs"
bash "$HOME/.pi/agent/scripts/run-tests.sh"
```

### Slash Commands Cheatsheet

| Command | Action |
| --- | --- |
| `/use-fast` / `/use-balanced` / `/use-deep` / `/use-gpt` | Switch active model and thinking level preset. |
| `/agent-status` | Show current model, thinking level, and active tools. |
| `/full [on\|off\|status]` | Toggle session-wide full access (`auto-approve` + `sandbox off`). |
| `/sandbox [status\|on\|offline\|off]` | Inspect or switch the `bwrap` execution sandbox independently. |
| `/undo [list\|<index>\|last]` | Inspect or restore pre-edit/write shadow snapshots (`pi-safety`). |
| `/resident-memory [--show]` | Show `RESIDENT.md` budget statistics or exact injected text. |
| `/sweep <question>` | Fan out parallel read-only explorers and synthesize a cited report. |
| `/delegate` / `/weekly-review` | Prompt templates for structured delegation and weekly self-optimization review. |

---

<a id="简体中文"></a>

## 简体中文

### 项目简介

本仓库是我在 **NixOS（Flakes + Home Manager）** 日常环境中实际运行的 `~/.pi/agent` 配置真源，面向 [Pi Coding Agent](https://pi.dev)（`1.7.0`），围绕五个核心原则构建：

1. **极简工具暴露面（`codemode.mode = "only"`）**：常规文件读写、联网检索与命令执行统一收敛到 `codemode`，低频管理类工具（`source_check`、`knowledge_*`）默认隐藏，按需通过 `searchTools()` / `describeTool()` 发现。
2. **双层命令安全链路**：命令行统一走单轨 PTY（本地打补丁的 `pi-codex-exec` 的 `exec_command`），按顺序经过 `rtk` 输出压缩 → `@gotgenes/pi-permission-system` AST 规则门禁 → Linux `bubblewrap`（`bwrap`）系统级沙箱。
3. **提示词三层分离**：跨代理通用工程底线（`AGENTS.md`）、主会话规则契约（`APPEND_SYSTEM.md`）与个人长期偏好（`memory/RESIDENT.md`）彼此解耦。
4. **5 角色纯功能子代理**：`explore` / `analyze` / `implement` / `review` / `lead` 分工明确，模型集中配置在 `settings.json`，配合精简结构化回执避免父上下文膨胀。
5. **可验证运维体系**：内置只读体检脚本 `pi-doctor.mjs`、9 组自动化单测（`scripts/run-tests.sh`）、运行时探针、SQLite/Restic 备份与零 token 自优化复盘闭环。

> [!WARNING]
> **平台适用范围（仅在 NixOS 验证）**：本仓库中的核心系统级能力——尤其是 Linux `bubblewrap`（`bwrap`）沙箱、`pi-codex-exec` 的 NixOS 适配补丁（`/nix/store`、`/etc/nixos`、Nix daemon socket 与默认 shell 处理）、`systemd` `agent-lab.slice` 资源限额以及用户级 systemd 定时服务——均**基于 NixOS 实现并仅在 NixOS 上完成测试**。尚未在其他 Linux 发行版、macOS 或 Windows 上验证，切换平台后的可用性与沙箱隔离边界均无法保证，需自行适配并实测。

**隐私与凭据边界**：仓库不包含任何 API Key、Token、`auth.json`、会话记录、记忆数据库或决策日志（由 [`.gitignore`](.gitignore) 与 [`scripts/pi-doctor.mjs`](scripts/pi-doctor.mjs) 双重把关）。部分脚本包含本机 NixOS 路径（如 `/home/xy`、本地 Magpie 网关地址等），复用前请按自身环境调整。

### 整体架构

```text
用户 / Pi TUI（运行在 systemd agent-lab.slice：4G 软限 / 6G 硬限 / 256 tasks）
 ├── 提示词与记忆层
 │    ├── AGENTS.md                 （主会话与所有子代理共享的工程底线）
 │    ├── APPEND_SYSTEM.md          （主会话工具通道、委派与边界契约）
 │    ├── memory/RESIDENT.md        （由 extensions/resident-memory.ts 每轮注入）
 │    └── Magic Context (0.49.87)   （上下文压缩 + 记忆 + 本机 ONNX 向量服务 :19384）
 ├── 命令执行安全链路
 │    └── exec_command ─▶ rtk 压缩 ─▶ pi-permission-system（AST 门禁）─▶ bwrap 沙箱
 │                                                                        └─ /full [on|off|status]
 ├── 子代理体系（pi-subagents）
 │    └── explore | analyze | implement | review | lead（含 subagent-receipts 与 /sweep）
 └── 诊断、测试与自动化
      ├── scripts/pi-doctor.mjs     （只读健康与安全审计）
      ├── scripts/run-tests.sh      （9 个测试文件一键验收）
      └── systemd user timers       （每日使用画像、每周外部信号、SQLite 与 Restic 备份）
```

### 目录结构

| 路径 | 说明 |
| --- | --- |
| [`settings.json`](settings.json) | Pi 核心配置：`codemode`、上下文压缩、重试、插件版本锁定与 `subagents.agentOverrides`。 |
| [`models.json`](models.json) | 模型与供应商注册表（主力走本地 Magpie 网关 `http://127.0.0.1:3425/v1`，含直连后备）。 |
| [`AGENTS.md`](AGENTS.md) / [`APPEND_SYSTEM.md`](APPEND_SYSTEM.md) | 跨代理工程底线与主会话运行契约。 |
| [`memory/RESIDENT.md`](memory/RESIDENT.md) | 长期个人偏好，按字符预算每轮自动注入 system prompt。 |
| [`agents/`](agents/) | 5 个在用通用子代理角色定义（`explore`、`analyze`、`implement`、`review`、`lead`）。 |
| [`extensions/`](extensions/) | 自研 TypeScript 扩展（见下表）及权限门禁、子代理配置文件。 |
| [`vendor/pi-codex-exec/`](vendor/pi-codex-exec/) | `pi-codex-exec` 补丁队列（`0001`–`0005`）以及 Linux `bwrap` 沙箱核心与单元测试。 |
| [`vendor/pi-knowledge/`](vendor/pi-knowledge/) | `pi-knowledge` 本地维护补丁与基线元数据。 |
| [`magic-context-config/`](magic-context-config/) | Magic Context（`@cortexkit/pi-magic-context`）JSONC 配置文件。 |
| [`prompts/`](prompts/) | 会话内提示词模板（`/delegate`、`/weekly-review`）。 |
| [`skills/`](skills/) | 本地工作流技能（`pi-workflow-notes`、`task-dispatcher`、`powerpoint`）。 |
| [`scripts/`](scripts/) | 日常启动器（`pi`）、`pi-doctor.mjs`、测试入口、Magic Context 补丁/升级脚本、统计与备份脚本及 systemd 单元。 |
| [`docs/`](docs/) | 日常使用、升级回滚与自优化闭环文档（`pi-daily.md`、`pi-upgrade.md`、`insights.md` 等）。 |

### 自研扩展一览

| 扩展文件 | 功能说明 |
| --- | --- |
| [`extensions/codemode-on-demand.ts`](extensions/codemode-on-demand.ts) | 封装内置 CodeMode（`models: false`），按需隐藏重型工具声明，降低上下文噪音。 |
| [`extensions/rtk.ts`](extensions/rtk.ts) | 通过 `rtk rewrite` 自动改写 `exec_command`/`bash` 命令以压缩冗长终端输出（缺失 `rtk` 时自动透传）。 |
| [`extensions/full-mode.ts`](extensions/full-mode.ts) | 会话内一键放行命令 `/full [on\|off\|status]`，联动 `/permission-system:auto-approve` 与 `/sandbox`，仅作用于当前交互式 TUI 会话。 |
| [`extensions/pi-safety/index.ts`](extensions/pi-safety/index.ts) | 在 `write`/`edit` 前为目标文件保留按项目隔离的影子快照，支持可再撤销的 `/undo [list\|<index>\|last]`。 |
| [`extensions/resident-memory.ts`](extensions/resident-memory.ts) | 自动清理 `memory/RESIDENT.md` 注释与 frontmatter、按整行边界截断注入，提供 `/resident-memory [--show]` 查看状态。 |
| [`extensions/model-switch.ts`](extensions/model-switch.ts) | 快捷切换模型与思考强度（`/use-fast`、`/use-balanced`、`/use-deep`、`/use-gpt`）及 `/agent-status`。 |
| [`extensions/magpie-model-candidates/`](extensions/magpie-model-candidates/) | Magpie 模型候选路由辅助扩展。 |
| [`extensions/subagent-receipts.ts`](extensions/subagent-receipts.ts) | 为 `pi-subagents` 生成有界、结构化的派发/完成回执，不篡改宿主侧原始统计与观察元数据。 |
| [`extensions/pi-sweep/index.ts`](extensions/pi-sweep/index.ts) | 多视角并行调研工具/命令 `/sweep`：多路只读 `explore` 并发取证，再由 `analyze` 去重汇总。 |
| [`extensions/magic-context-loader.ts`](extensions/magic-context-loader.ts) | 加载 vendor 中的 `@cortexkit/pi-magic-context`，隔离存储与日志目录（可用 `PI_MAGIC_CONTEXT_OFF=1` 单次关闭）。 |
| [`extensions/herdr-agent-state.ts`](extensions/herdr-agent-state.ts) | 在 Herdr 环境下通过 Unix Socket 上报 `working`/`blocked`/`idle` 状态。 |

### 子代理角色分工

模型集中配置在 [`settings.json`](settings.json) 的 `subagents.agentOverrides`，角色文件仅保留工具面与思考强度：

| 角色 | 工具面 | 默认模型 | 职责定位 |
| --- | --- | --- | --- |
| [`explore`](agents/explore.md) | 只读 + 联网（无 shell） | `magpie/auto/deepseek-v4.1-flash` | 快速代码侦察与轻量联网定位。 |
| [`analyze`](agents/analyze.md) | 只读 + PTY 命令 + 联网 | `magpie/auto/deepseek-v4-pro` | 大日志/上下文取证分析与架构方案权衡。 |
| [`implement`](agents/implement.md) | 读写 + CodeMode + PTY + 联网 | `magpie/auto/deepseek-v4.1-flash` | 限定范围内的实现、调试与验证。 |
| [`review`](agents/review.md) | 只读 + PTY 命令 + 联网 | `magpie/group/gpt6.2sol` | 独立验收核查，输出机器可解析的 `VERDICT: PASS\|FAIL\|BLOCKED`。 |
| [`lead`](agents/lead.md) | 写 + 派工（嵌套深度 ≤ 2） | `magpie/group/gpt6.2sol` | 复杂任务两层拆分，统筹 `implement` 与 `explore` 并核对证据。 |

### 权限门禁与沙箱机制

1. **调用前 AST 规则门禁（`@gotgenes/pi-permission-system`）**：规则位于 [`extensions/pi-permission-system/config.json`](extensions/pi-permission-system/config.json)，对敏感路径写入（`~/.pi/agent`、`/etc/nixos`、`~/.config/magpie`、`~/.config/systemd/user`）和高危命令（递归 `rm`、`git push --force`、`git reset --hard`、`sudo`、`nixos-rebuild switch`、发包命令等）默认拦截询问。
2. **执行期 Linux 沙箱（`bubblewrap`，仅在 NixOS 实测）**：通过 [`vendor/pi-codex-exec/bwrap-core.ts`](vendor/pi-codex-exec/bwrap-core.ts) 与补丁 [`0004-linux-bwrap-sandbox.patch`](vendor/pi-codex-exec/0004-linux-bwrap-sandbox.patch) 实现：遮蔽凭据及备份目录、隐藏 `/mnt`、`~/.pi/agent` 与 `/etc/nixos` 只读挂载，支持 `nix build`/`nixos-rebuild build` 但无法 `switch`，缺失 `bwrap` 时拒绝静默降级。*（挂载布局与隔离行为仅在 NixOS 环境下验证，其他 Linux 发行版未测试且不适用于 macOS/Windows。）*
3. **单会话一键全放行**：在交互式 TUI 空闲状态下输入 `/full`（或 `/full on`）可仅在本次会话内同时打开 `auto-approve` 并关闭 `bwrap`；输入 `/full off` 立即恢复保护，无头/RPC 模式下自动拒绝关闭沙箱。

### 快速上手与适配

```bash
# 1. 克隆到 ~/.pi/agent（如已有本地配置请先备份）
git clone git@github.com:xy1092/pi-config.git "$HOME/.pi/agent"

# 2. 首次启动前按本机环境调整：
#    - settings.json（vendor 绝对路径与启用模型）
#    - models.json（替换本地 Magpie 网关或配置自己的 API Provider）
#    - extensions/subagent/config.json（defaultSessionDir 路径）
#    - agents/*.md（subagentOnlyExtensions 路径）

# 3. 安装带 systemd slice 限额的日常启动器与定时器（可选，适用于 NixOS/Linux）
"$HOME/.pi/agent/scripts/install-pi-daily.sh"

# 4. 运行只读体检与全套自动化测试
node "$HOME/.pi/agent/scripts/pi-doctor.mjs"
bash "$HOME/.pi/agent/scripts/run-tests.sh"
```

### 常用斜杠命令速查

| 命令 | 作用 |
| --- | --- |
| `/use-fast` / `/use-balanced` / `/use-deep` / `/use-gpt` | 一键切换模型档位与思考强度。 |
| `/agent-status` | 查看当前生效模型、思考强度与可用工具列表。 |
| `/full [on\|off\|status]` | 切换当前会话全放行模式（`auto-approve` + `sandbox off`）。 |
| `/sandbox [status\|on\|offline\|off]` | 单独查看或切换 `bwrap` 执行沙箱状态。 |
| `/undo [list\|<index>\|last]` | 查看或回滚 `write`/`edit` 前的影子快照（`pi-safety`）。 |
| `/resident-memory [--show]` | 查看常驻记忆预算统计或实际注入内容。 |
| `/sweep <问题>` | 启动多路只读 `explore` 并行调研并由 `analyze` 汇总。 |
| `/delegate` / `/weekly-review` | 结构化派发模板与每周自优化复盘流程。 |
