# 升级与回滚

原则：**一次只升一个组件，升完立刻验收，未通过立刻回滚**。Pi ↔ 插件 ↔ Magic Context ↔ 知识库 ↔ Magpie 之间有隐式依赖，同时升多个版本时异常无法定根因。

体检入口只有一条命令，升级前后各跑一次并保存输出：

```bash
cd ~/.pi/agent
node scripts/pi-doctor.mjs                                    # 人读
node scripts/pi-doctor.mjs --json > /tmp/doctor-before.json    # 存档对比
```

`pi-doctor` 只读：不安装、不下载、不写配置，也**不调用 `pi list`**（Pi 1.5.2 上该命令会按 `settings.json` 补装缺失包，属于写操作）。包状态直接读 `npm/node_modules/<pkg>/package.json`。退出码 0 = 无 FAIL，1 = 有 FAIL，2 = 参数错误。WARN 不阻断交付，但每条都要能解释。

## 升级顺序

1. Pi 本体 → 2. npm 插件 → 3. Magic Context（vendor 包）→ 4. 外部模块（Magpie）→ 5. 配置文件与角色

从底层往上升，底层不稳时不要排查上层问题。`extensions/subagent/config.json` 的 `checkpointBeforeDeadlineMs`（300000）只对带截止时限的异步单代理 run 生效：截止前 5 分钟让子代理收束并报告改动、构建/测试状态与剩余工作；它不是超时后的补救边界。

## 1. Pi 本体

当前锁定 **1.5.2**（`settings.lastChangelogVersion` = `1.5.2`，二进制由 NixOS 提供，不在 `~/.pi` 内安装）。

**升级后检查**

```bash
pi --version
node ~/.pi/agent/scripts/pi-doctor.mjs              # 期望 0 FAIL
pi -p 'answer with the number of tools you can call directly, and nothing else' --no-session
```

判据：顶层工具数不突变（本机 codemode 模式下是少数几个：`codemode`、`ask_user`、`subagent`、`contact_supervisor`、`subagent_supervisor`、`bg_wait`）。突然出现几十个说明 `codemode.mode` 解析有变，先查该版本 CHANGELOG，不要改配置凑数。

**回滚**：切 Nix 代际（见下文「Nix 代际」），或让 home-manager 回到上一个 flake revision；之后用 `pi --version` 与 `pi-doctor` 复核。

## 2. npm 插件

清单在 `settings.json` 的 `packages`，实际安装目录 `~/.pi/agent/npm/node_modules/`。当前：pi-web-access 0.44.0、pi-ask-user 0.17.0、pi-atelier 0.16.0、pi-subagents 0.83.0、pi-compact-tools 0.16.6、pi-powerpoint 1.0.0、pi-knowledge 0.12.0。

一次只改一个条目的版本号，然后：

```bash
node ~/.pi/agent/scripts/pi-doctor.mjs | grep 'packages installed'   # 期望 PASS，且没有版本漂移 WARN
```

判据：doctor 的 `packages installed` 为 PASS；插件导出的**工具名**未变（工具名是 `APPEND_SYSTEM.md` 与 `agents/*.md` 的调用契约，改名会静默失效）；`web-search fallbackOn` 与 `web-search providers` 仍 PASS：pi-web-access 在加载配置时校验这两项，未知值直接抛错（doctor 从已装包源码里提 `VALID_ROUTING_KINDS` 与 `RESOLVED_SEARCH_PROVIDERS`，所以升级后能直接看出旧配置里的值是否还合法）；有 UI 的插件在终端实看渲染效果。

**回滚**：把 `packages` 里那一行改回旧版本号让 Pi 装回旧版；不要用批量升级命令，一次升全部包会让故障无法归因。

## 3. Magic Context

vendor 包 `vendor/node_modules/@cortexkit/pi-magic-context`，当前 **0.49.12**，由 `extensions/magic-context-loader.ts` 加载，存储目录 `~/.pi/agent/magic-context-storage`。

升级前先读新版 CHANGELOG 里的 **database migration**。它有自己的持久化记忆库，破坏性迁移之后仅退回旧版本包，旧版可能读不了新库。

```bash
# 操作数据库前退出所有 Pi 进程，避免 SQLite WAL 并发写
node ~/.pi/agent/scripts/pi-doctor.mjs | grep -E 'magic context'
```

判据：doctor 的 `magic context thresholds` 为 PASS（5 个钉住值：`memory.injection_budget_tokens` 16000、`execute_threshold_percentage` 60、`protected_tokens` 96000、`history_budget_percentage` 0.25、`historian_timeout_ms` 600000）；`magic context package` 报出版本；开一个小会话走一次压缩，确认摘要正常。

**回滚**：Restic 还原 `magic-context-storage/` 与 `vendor/`（见「Restic 快照」），退出 Pi 后再还原。

## 4. 外部模块：Magpie

`models.json` 的 `providers.magpie` 指向 `http://127.0.0.1:3425/v1`，judge 和多个角色都走这条路由。

判据：Magpie 服务在 `127.0.0.1:3425` 可用；重启 Pi 后开新会话，首个回复正常（模型解析成功即说明路由通）；`pi-doctor` 的 `credential references` 仍为 PASS。

**回滚**：把 Magpie 二进制降回上一版本并重启服务；配置侧不用改（`models.json` 只写 baseUrl 与模型 id）。

## 5. 配置文件与角色

改 `settings.json`、`AGENTS.md`、`APPEND_SYSTEM.md`、`agents/*.md`、`prompts/*.md` 之后：

```bash
cd ~/.pi/agent && git diff
node scripts/pi-doctor.mjs          # 期望 0 FAIL
```

判据：doctor 的 `judge config vs AGENTS.md`（AGENTS.md 描述的 judge 必须等于 `extensions/pi-approval/config.json`）、`APPEND_SYSTEM.md budget`（≤800 字符，约 200 token/轮）、`subagent roles`（每个角色都有 `model:` 且能在 `models.json` 解析）、`subagent config`（`extensions/subagent/config.json` 的数值键合法，非法值会让 pi-subagents 加载失败而不是回退默认）、`placeholders resolved` 全部 PASS。

**回滚**：`git checkout -- <file>` 或 `git revert <SHA>`；已提交的改动以 commit 为回滚单位，不在会话里手改回来。

## Restic 快照

升级前对状态目录做一次带标签的快照（脚本 `scripts/backup-restic.sh`，仓库 `/run/media/xy/shandisk/restic-nixos`）：

```bash
restic backup ~/.pi/agent ~/.config/cortexkit --tag pre-upgrade-$(date +%F)
restic snapshots --tag pre-upgrade    # 确认快照在
```

回滚时先还原到临时目录核对，再覆盖回原位；不要直接覆盖正在被 Pi 使用的数据库：

```bash
restic restore <snapshot-id> --target /tmp/restore
ls /tmp/restore/home/xy/.pi/agent
cd ~/.pi/agent && git status          # 确认没有未提交改动被覆盖
```

## Nix 代际

```bash
sudo nix-env --list-generations --profile /nix/var/nix/profiles/system | tail -5
home-manager generations | head -5
```

切回上一代（先试 `test` 只切换不重启，确认无异常再 `switch`）：

```bash
sudo nix-env --list-generations --profile /nix/var/nix/profiles/system | tail -5
sudo nix-env --switch-generation <N> --profile /nix/var/nix/profiles/system
sudo /run/current-system/bin/switch-to-configuration switch
```

切换后用 `which pi`、`pi --version`、`node ~/.pi/agent/scripts/pi-doctor.mjs` 复核二进制路径和版本，不要只看 `pi --version`：PATH 可能仍指向旧包装器 `~/.local/bin/pi`。

## 平台差异

只支持 NixOS/Linux：

- 凭据只有 `$VAR` 引用（没有 macOS Keychain 的 `!command` 形式）；
- Magic Context 配置在 XDG 的 `~/.config/cortexkit/magic-context.jsonc`，仓库内另存一份 `magic-context-config/cortexkit/magic-context.jsonc`，doctor 两处都比对；
- 无 launchd、Keychain、`.app` 路径；后台任务用 user systemd 单元（`scripts/systemd/`）。

## 暂缓升级的情形

- 正在跑长任务或跨模块工作流：等它交付归档再升。
- Magic Context 发布数据库迁移且还没做冷备。
- 系统里还有未定位的异常（偶发超时、某个工具报错）：先查清现状。
- 锁定理由仍然成立（例如 `pi list` 在当前 Pi 版本会补装包，升级前先确认新版本行为）。

## 旧会话与新配置

`settings.json` 在进程启动时读取，`/reload` 只重载扩展与角色，不重读 settings；改配置后要新起进程。工具面每轮按当前设置重算，旧会话 resume 后拿到的是当前工具集，但历史里「直接调 `read`」这类用法会被模仿，可能得到 tool not found。规整做法是用 `/new` 起新会话，把要交接的内容贴进去。
