# 普通 Pi 的日常入口

`pi` 从 PATH 进入 `~/.local/bin/pi`，转交系统自带的 Pi。启动器复用 `agent-lab.slice`，整个 slice 共享 4 GiB 回收阈值、6 GiB 内存上限、1 GiB swap 和 256 个 tasks。子进程自动继承所在 slice 的限额。用户级 systemd 或 slice 不可用时，启动器向 stderr 提示，然后直接运行 Pi。

Magic Context 负责日常记忆和上下文压缩。普通 Pi 使用现有配置和会话目录。

## 恢复环境后的检查

在 NixOS 已安装 `agent-lab.slice` 并恢复日常 Pi 配置后，执行以下命令。

```bash
~/.pi/agent/scripts/install-pi-daily.sh
command -v pi
pi --version
systemctl --user show agent-lab.slice -p LoadState -p MemoryHigh -p MemoryMax
systemctl --user list-timers 'pi-insights*'
```

安装脚本用软链连接仓库文件，遇到已有的不同文件会退出。需要临时绕过包装器时可直接执行 `/run/current-system/sw/bin/pi`。删除安装脚本创建的 `~/.local/bin/pi` 软链后，新进程走原启动路径。

用 `~/.pi/agent/scripts/backup-restic.sh --status` 查看介质及上一次成功时间。挂载介质后，`systemctl --user start restic-backup.service` 运行备份，`journalctl --user -u restic-backup.service` 查看结果。恢复演练应从实际 Restic 快照提取配置和会话到独立目录，再核对版本与普通 Pi 的启动行为。

## 模型、快捷命令与视图

- `/use-fast`：`auto/deepseek-v4.1-flash` / low；`/use-balanced`：`auto/deepseek-v4.1-flash`（Magpie 路由）/ high；`/use-deep`：`auto/deepseek-v4-pro` / high；`/use-gpt`：`group/gpt6.2sol` / high。四档以 `extensions/model-switch.ts` 的 presets 为准（`/use-balanced` 是 high，不是 low）。全部经 Magpie，DeepSeek 直连 provider 余额不足会返回 402。
- `/agent-status` 查看实际模型与工具；`/undo list` 与 `/undo last` 查看或恢复 `edit`/`write` 前快照（`pi-safety` 扩展）。
- 模型 scope 由 `settings.json` 的 `enabledModels` 决定，`magpie visible pi` 是 Magpie 侧的隐藏名单，两者不是同一层。

## 自优化闭环

每周用 `/weekly-review` 读 `insights/latest.md`、`--diff` 结果与 `insights/signals/`，产出优化提案；insights 数据含 prompt 原文与私人历史，不入库。低风险改动（`AGENTS.md` 追加规则 ≤15 行且附证据、明显参数误用修正、insights 脚本）可直接实施，但必须 git commit 并在 `CHANGELOG.md` 顶部记一行；其余只提案。边界、commit 格式与回滚见 `docs/insights-policy.md`。

## Magic Context 运行方式

Magic Context 是日常 Pi 的主要记忆与压缩层，普通 Pi 复用 `agent-lab.slice`。单次运行可用 `PI_MAGIC_CONTEXT_OFF=1` 关闭。

- 向量模型由用户服务 `magic-context-embedding.service` 通过 `127.0.0.1:19384/v1` 提供，Node/ONNX 后端运行，文本仅发往本机，不走云端 embedding。
- Dreamer 的定时任务依赖 Pi 进程运行，不是独立的系统定时服务；本机已按方案关闭 Dreamer 注入。
- Historian 默认 `magpie/group/gpt6.2sol` / medium，后备 `magpie/auto/deepseek-v4-pro` / high（该模型 `thinkingLevelMap.medium` 为 null，写 medium 等于不生效），历史摘要启用二次编辑，超时 `historian_timeout_ms: 600000`。
- `ctx_*` 与 `todowrite` 在 smart/auto 权限模式下直接放行；后台助手只加载 Magic Context 自带的作用域工具，不加载主会话的整套扩展。
- 定时 SQLite 备份由 `pi-memory-backup.timer` 调用 `scripts/backup-magic-context.py`，保留最近 7 份，目录不入库。

## 权限门禁与沙箱

`@gotgenes/pi-permission-system` 是工具调用前的 AST 规则门禁，`bwrap` 是 `exec_command` 的执行沙箱，两者串行且互不替代：

1. `tool_call` 阶段：`extensions/rtk.ts` 改写 `exec_command.cmd`，然后 `pi-permission-system` 审核 `cmd` 与 `workdir`；
2. `execute()` 阶段：`pi-codex-exec` 用 `bwrap` 拉起子进程。

规则文件是 `extensions/pi-permission-system/config.json`；**同一 scope 内最后一条匹配的规则胜出**，链式命令按 `&&`/`||`/`;`/`|` 拆开后逐条匹配、取最严格结果。`*` 通配符跨空格，所以 `rm -rf /tmp/*` 这类规则会连带放行 `rm -rf /tmp/a ../src`：本机不写目录级 `rm` 放行规则，递归删除一律先问（一次会话内批准）。`sudo`、`xargs`、`find -exec`、`bash -c` 等包装命令的 allow 会被强制抬到 ask。

`bwrap` 内 `/mnt` 不挂载，`~/.pi/agent` 与 `/etc/nixos` 只读，`nix build` / `nixos-rebuild build` 可用（挂载了 daemon socket），`switch` 不可用。手动进出沙箱用 `/sandbox status|on|offline|off`。单次交互会话需要完全放行（同时开启 `auto-approve` 并关闭 `bwrap` 沙箱）时，在 Pi 内直接执行 `/full`（或 `/full on`），恢复保护执行 `/full off`，查看状态执行 `/full status`（由 `extensions/full-mode.ts` 联动 `/permission-system:auto-approve` 与 `/sandbox`，仅影响当前会话，不写文件）。旧 `extensions/pi-approval` 已归档到 `archive/disabled-extensions/pi-approval`，不再加载。

需要验证会改变 NixOS 系统态的新想法时，默认仍走轻量 `bwrap`，按需切入 `nixos-container` 实验容器 `pi-lab`：在终端执行 `cd /etc/nixos && just lab-up`（含隔离 worktree `~/tmp/nixos-lab-wt`），然后在交互式 Pi TUI 内执行 `/lab on` 接入容器（通过 `lab_exec` 执行容器内命令，用 `/lab switch` 免宿主机 `sudo` 热切换），用完执行 `/lab off` 切回轻量模式或 `just lab-down` / `just lab-reset` 关停销毁（由 `extensions/nixos-lab.ts` 实现）。

## 子代理角色与派发

角色文件在 `agents/`，模型集中在 `settings.json` 的 `subagents.agentOverrides`，角色文件只留 `thinking:`。

| 角色 | 工具面 | 用途 |
| --- | --- | --- |
| `explore` | 只读 + 联网 | 找文件、符号、依赖、调用链（无 shell） |
| `analyze` | 只读 + 命令/联网 | 大日志、文档、复杂上下文取证，兼做架构方案设计 |
| `implement` | 写 + 命令/联网 | 实现、调试、验证 |
| `review` | 只读 + 命令/联网 | 独立验收，输出 PASS/FAIL/BLOCKED |
| `lead` | 写 + 派工 | 两层委派，最多嵌套 2 层 |

旧角色 `explorer-fast`/`implementer`/`analyst-deep`/`reviewer` 已重命名为上表 5 个通用名；`planner`、`ecosystem-researcher`、`kaoyan-researcher` 已归档到 `archive/disabled-agents/`（方案设计并入 `analyze`，生态调研由带联网的 `explore`/`analyze` 覆盖）。`implement`/`analyze`/`review`/`lead` 四个有 shell 的角色在 frontmatter 用 `subagentOnlyExtensions` 强制挂 `extensions/rtk.ts` 与 `vendor/pi-codex-exec`，因此子代理同样受 `bwrap` 沙箱与权限门禁约束。写多步 workflow 前先读技能 `pi-workflow-notes`。

派发一次的六要素：目标、精确路径与所有权、已知证据、约束与禁区、必跑检查、验收标准。builtin 写角色已通过 `subagents.disableBuiltins` 关闭。只读角色无法写报告文件，需要落盘时改用 `implement` 或由主会话落盘。子代理运行态写入 `subagent-sessions/`，`globalConcurrencyLimit` 为 4，每会话最多 2 个活动异步 run。

## 升级与体检

```bash
node ~/.pi/agent/scripts/pi-doctor.mjs
bash ~/.pi/agent/scripts/run-tests.sh
timeout 60 node ~/.pi/agent/scripts/pi-runtime-probe.mjs --yes
```

`pi-doctor` 只读，不会调用 `pi list`（那会在 Pi 1.5.2 上装包）。升级、回滚与代际操作的完整流程见 `docs/pi-upgrade.md`。
