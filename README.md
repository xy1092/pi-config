# pi-config

> Personal [Pi Coding Agent](https://pi.dev) (`1.7.0`) configuration on NixOS — CodeMode-only, AST permission gate, Linux `bwrap` sandbox, 5-role subagents, and automated checks.

[English](#english) · [简体中文](#简体中文) · [Reference / 速查](#reference--速查)

```text
exec_command ─▶ rtk rewrite ─▶ pi-permission-system (AST gate) ─▶ bwrap sandbox  (/full to toggle)
Pi TUI (systemd agent-lab.slice: 4G/6G/256) ─▶ AGENTS.md + APPEND_SYSTEM.md + RESIDENT.md + Magic Context
```

---

<a id="english"></a>

## English

> [!WARNING]
> **NixOS Only**: Core system features — the `bubblewrap` (`bwrap`) sandbox, `pi-codex-exec` NixOS patches (`/nix/store`, `/etc/nixos`, Nix daemon socket, default shell), `systemd` `agent-lab.slice` limits, and user timers — are implemented and tested **exclusively on NixOS**. Behavior and sandbox isolation on other Linux distributions, macOS, or Windows are untested and not guaranteed.

- **Lean Tool Surface**: `codemode.mode = "only"` (`inlineBudget = 0`); low-frequency tools (`source_check`, `knowledge_*`) stay hidden until discovered via `searchTools()`.
- **Two-Layer Shell Safety & Tiered Sandbox**: Single-track PTY (`pi-codex-exec`) → `rtk` compression → AST rules (`@gotgenes/pi-permission-system`) → `bwrap` OS sandbox by default (masks credentials, hides `/mnt`, mounts `~/.pi/agent` & `/etc/nixos` read-only). Use `/lab [up|on|off|down|switch]` to escalate into an isolated `nixos-container` (`pi-lab`) for system-level NixOS experiments, or `/full [on|off|status]` in an idle TUI session for temporary host full access.
- **Three-Layer Prompts & Memory**: Shared baseline ([`AGENTS.md`](AGENTS.md)), main-session contract ([`APPEND_SYSTEM.md`](APPEND_SYSTEM.md)), per-turn preferences ([`memory/RESIDENT.md`](memory/RESIDENT.md)), plus vendored Magic Context (`0.49.87`) with local ONNX embeddings (`:19384`).
- **5 General-Purpose Subagents**: `explore`, `analyze`, `implement`, `review`, `lead` with centralized models in [`settings.json`](settings.json), compact receipts, and `/sweep`.
- **Verifiable & Private**: Read-only [`pi-doctor.mjs`](scripts/pi-doctor.mjs) + 10 test suites ([`run-tests.sh`](scripts/run-tests.sh)). No secrets, `auth.json`, sessions, or logs are committed.

```bash
git clone git@github.com:xy1092/pi-config.git "$HOME/.pi/agent"
# Adapt host-specific paths & providers in settings.json, models.json, agents/*.md, extensions/subagent/config.json
"$HOME/.pi/agent/scripts/install-pi-daily.sh"   # optional: NixOS systemd slice launcher & timers
node "$HOME/.pi/agent/scripts/pi-doctor.mjs" && bash "$HOME/.pi/agent/scripts/run-tests.sh"
```

---

<a id="简体中文"></a>

## 简体中文

> [!WARNING]
> **仅在 NixOS 验证**：核心系统级能力——`bubblewrap`（`bwrap`）沙箱、`pi-codex-exec` 的 NixOS 补丁（`/nix/store`、`/etc/nixos`、Nix daemon socket 与默认 shell）、`systemd` `agent-lab.slice` 资源限额及用户定时器——均**基于 NixOS 实现且仅在 NixOS 实测**。换到其他 Linux 发行版、macOS 或 Windows 未经测试，可用性与沙箱隔离边界均无法保证，需自行适配验证。

- **极简工具面**：`codemode.mode = "only"`（`inlineBudget = 0`），重型管理类工具（`source_check`、`knowledge_*`）按需通过 `searchTools()` 发现。
- **双层命令安全与分层沙箱**：单轨 PTY（`pi-codex-exec`）→ `rtk` 输出压缩 → AST 规则门禁（`@gotgenes/pi-permission-system`）→ 默认轻量 `bwrap` 沙箱（遮蔽凭据、隐藏 `/mnt`、`~/.pi/agent` 与 `/etc/nixos` 只读）。需要验证 NixOS 系统级变更时，用 `/lab [up|on|off|down|switch]` 按需切入隔离 `nixos-container`（`pi-lab`）；单次交互会话临时全放行可用 `/full [on|off|status]`。
- **三层提示词与记忆**：通用工程底线（[`AGENTS.md`](AGENTS.md)）、主会话契约（[`APPEND_SYSTEM.md`](APPEND_SYSTEM.md)）、每轮注入的个人偏好（[`memory/RESIDENT.md`](memory/RESIDENT.md)），搭配本地 Magic Context（`0.49.87`）与本机 ONNX 向量服务（`:19384`）。
- **5 角色通用子代理**：`explore` / `analyze` / `implement` / `review` / `lead`，模型集中配置在 [`settings.json`](settings.json)，配合精简回执与 `/sweep` 并行调研。
- **可验证且不含凭据**：内置只读体检 [`pi-doctor.mjs`](scripts/pi-doctor.mjs) 与 10 组单测（[`run-tests.sh`](scripts/run-tests.sh)）；仓库不含任何 API Key、`auth.json`、会话或日志（部分脚本含 `/home/xy` 与本机 Magpie 网关路径，复用前请自行替换）。

```bash
git clone git@github.com:xy1092/pi-config.git "$HOME/.pi/agent"
# 按本机环境替换 settings.json、models.json、agents/*.md、extensions/subagent/config.json 中的路径与模型
"$HOME/.pi/agent/scripts/install-pi-daily.sh"   # 可选：安装 NixOS systemd slice 启动器与定时器
node "$HOME/.pi/agent/scripts/pi-doctor.mjs" && bash "$HOME/.pi/agent/scripts/run-tests.sh"
```

---

<a id="reference--速查"></a>

## Reference / 速查

| Command / 命令 | Description / 说明 |
| --- | --- |
| `/use-fast` `/use-balanced` `/use-deep` `/use-gpt` | Switch model & thinking preset / 切换模型与思考强度 |
| `/full [on\|off\|status]` | Toggle session-wide `auto-approve` + `sandbox off` / 单会话全放行开关 |
| `/lab [up\|on\|off\|down\|switch\|status]` | Toggle isolated NixOS `pi-lab` container sandbox / 按需切换 NixOS 实验容器 |
| `/sandbox [status\|on\|offline\|off]` | Control `bwrap` sandbox independently / 单独切换 `bwrap` 沙箱 |
| `/undo [list\|<index>\|last]` | Restore pre-edit shadow snapshots / 回滚写前影子快照（`pi-safety`） |
| `/resident-memory [--show]` | Inspect `RESIDENT.md` budget or content / 查看常驻记忆统计或全文 |
| `/sweep <question>` · `/agent-status` | Multi-agent research fan-out · active model/tools / 并行调研 · 当前状态 |
| `/delegate` · `/weekly-review` | Delegation & weekly self-optimization templates / 委派与每周复盘模板 |

<details>
<summary><strong>Subagent Roles / 子代理角色 (5)</strong></summary>

| Role | Tools | Default Model (`settings.json`) | Purpose / 职责 |
| --- | --- | --- | --- |
| [`explore`](agents/explore.md) | Read-only + Web | `magpie/auto/deepseek-v4.1-flash` | Fast reconnaissance / 快速代码与网页侦察 |
| [`analyze`](agents/analyze.md) | Read-only + PTY + Web | `magpie/auto/deepseek-v4-pro` | Evidence & architecture / 取证分析与方案权衡 |
| [`implement`](agents/implement.md) | Write + CodeMode + PTY | `magpie/auto/deepseek-v4.1-flash` | Scoped changes & tests / 实现、调试与验证 |
| [`review`](agents/review.md) | Read-only + PTY + Web | `magpie/group/gpt6.2sol` | Independent `PASS\|FAIL\|BLOCKED` / 独立验收 |
| [`lead`](agents/lead.md) | Write + Subagent (≤2) | `magpie/group/gpt6.2sol` | Two-tier delegation / 两层拆分与统筹 |

</details>

<details>
<summary><strong>Custom Extensions / 自研扩展 (12)</strong></summary>

- [`extensions/codemode-on-demand.ts`](extensions/codemode-on-demand.ts) — CodeMode wrapper (`models: false`) with on-demand hidden tools / 按需隐藏重型工具
- [`extensions/rtk.ts`](extensions/rtk.ts) — `rtk rewrite` token saver for `exec_command` & `bash` / 命令输出压缩
- [`extensions/full-mode.ts`](extensions/full-mode.ts) — Interactive `/full` toggle chaining `auto-approve` + `sandbox` / 会话全放行联动
- [`extensions/nixos-lab.ts`](extensions/nixos-lab.ts) — Tiered `/lab` switcher & direct `lab_exec` into `pi-lab` container / 分层 NixOS 容器开关与直连工具
- [`extensions/pi-safety/index.ts`](extensions/pi-safety/index.ts) — Pre-write shadow snapshots & `/undo` / 写前快照与撤销
- [`extensions/resident-memory.ts`](extensions/resident-memory.ts) — Per-turn `RESIDENT.md` injector & `/resident-memory` / 常驻偏好注入
- [`extensions/model-switch.ts`](extensions/model-switch.ts) — `/use-*` presets & `/agent-status` / 模型快切与状态
- [`extensions/magpie-model-candidates/`](extensions/magpie-model-candidates/) — Magpie candidate routing helpers / Magpie 路由辅助
- [`extensions/subagent-receipts.ts`](extensions/subagent-receipts.ts) — Compact structured receipts for `pi-subagents` / 精简子代理回执
- [`extensions/pi-sweep/index.ts`](extensions/pi-sweep/index.ts) — Parallel `explore` → `analyze` synthesis (`/sweep`) / 多路并行调研
- [`extensions/magic-context-loader.ts`](extensions/magic-context-loader.ts) — Vendored Magic Context loader (`PI_MAGIC_CONTEXT_OFF=1`) / Magic Context 加载器
- [`extensions/herdr-agent-state.ts`](extensions/herdr-agent-state.ts) — Live `working`/`blocked`/`idle` socket reporter for Herdr / Herdr 状态上报

</details>

<details>
<summary><strong>Repository Layout & Docs / 目录结构与文档</strong></summary>

- [`settings.json`](settings.json) · [`models.json`](models.json) · [`web-search.json`](web-search.json) · [`compact-tools.json`](compact-tools.json) — Core Pi, model, search & UI settings
- [`AGENTS.md`](AGENTS.md) · [`APPEND_SYSTEM.md`](APPEND_SYSTEM.md) · [`memory/RESIDENT.md`](memory/RESIDENT.md) — Three-layer prompt & preference files
- [`extensions/pi-permission-system/config.json`](extensions/pi-permission-system/config.json) · [`extensions/subagent/config.json`](extensions/subagent/config.json) — Permission rules & subagent limits
- [`vendor/pi-codex-exec/`](vendor/pi-codex-exec/) · [`vendor/pi-knowledge/`](vendor/pi-knowledge/) — Managed patches (`0001`–`0005`), `bwrap` sandbox core & tests
- [`magic-context-config/`](magic-context-config/) · [`prompts/`](prompts/) · [`skills/`](skills/) — Magic Context config, slash templates & skills
- [`scripts/`](scripts/) — Daily launcher, `pi-doctor.mjs`, `run-tests.sh`, patch/upgrade/backup/insights scripts & `systemd` units
- [`docs/`](docs/) — Detailed guides: [`pi-daily.md`](docs/pi-daily.md), [`pi-upgrade.md`](docs/pi-upgrade.md), [`insights.md`](docs/insights.md), [`insights-policy.md`](docs/insights-policy.md)

</details>
