# 升级与回滚

原则：**一次只升一个组件，升完立刻验收，未通过立刻回滚**。Pi ↔ 插件 ↔ Magic Context ↔ 知识库 ↔
Magpie 之间有隐式依赖，同时升多个版本时异常无法定根因。

**本流程不含任何自动闸门脚本，关键判断由操作者完成。** 备份是否完整、还原出来的东西是不是你要的、
当前代际能不能回滚，全部由下面列出的命令输出加人眼核对决定；仓库里没有备份/回滚/代际判断的替身脚本。
撤掉旧脚本的理由写在 `CHANGELOG.md` 2026-11-22 那条：12 轮对抗复审后净收益为负。

## 推荐升级顺序

1. Pi 本体 → 2. npm 插件 → 3. Magic Context（vendor 包）→ 4. pi-knowledge 补丁 → 5. 外部模块（Magpie）→
6. 配置文件与角色

从底层往上推，底层不稳时不要排查上层问题。

## 升级前：保存基线

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
node scripts/pi-doctor.mjs | tee "$HOME/tmp/pi-doctor-before-$(date +%Y%m%d).txt"
bash scripts/run-tests.sh 2>&1 | tee "$HOME/tmp/pi-tests-before-$(date +%Y%m%d).log"
cp -p "$HOME/.pi/agent/settings.json" "$HOME/.pi/agent/settings.json.bak-$(date +%Y%m%d)"
ls -l "$HOME/.pi/agent/settings.json.bak-"*
```

`tee` 的退出码是管道末端的，真正的判据是 `log` 里有没有 `FAIL` 与非零用例；`set -o pipefail` 让
`pi-doctor` 的失败也能终止这一块。

## 每一步的验收命令（固定两条）

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
node scripts/pi-doctor.mjs      # 判据：0 FAIL、退出码 0；PASS/WARN 计数以 pi-doc-numbers 为准
bash scripts/run-tests.sh       # 判据：每个测试文件全绿、退出码 0
```

- `pi-doctor` 只读：它不安装、不下载、不写配置，也不调用 `pi list`（该命令会按 `settings.json` 补装缺失包，
  属于写操作）。退出码 0 = 无 FAIL，1 = 有 FAIL，2 = 参数错误。WARN 不阻断交付，但每条都要能解释。
- 计数不写在本文件里：doctor 的 PASS/WARN/FAIL/总项数、`--modules` 各部分与每个测试文件的用例数都由
  `node scripts/pi-doc-numbers.mjs` 实跑后打印（`--json` 可机读）。手写的数字每次新增检查都会过期，
  上一版这里的计数就是过期的。判据是 0 FAIL + 每个测试文件全绿，不是某个具体总数。
- 分组复核（同一个脚本的子集）：`--modules core`、`--modules memory`、`--modules magpie` 分别跑，三份计数
  相加应当等于默认全量；具体数字同样取 `pi-doc-numbers` 的输出。
- `run-tests.sh` 只跑 `git ls-files` 里的 `*.test.mjs`，并拒绝会隐藏用例的过滤参数
  （`--test-name-pattern`、`--test-only`、`--test-skip-pattern` 等一律退出 2）。不要用裸 `node --test`
  当验收命令：Node 的发现规则不看 `.gitignore`，`backups/` 里的归档会被扫进去。
- 测试清单（文件数与本仓库一致，改测试文件时这里也要改；`scripts/docs-commands.test.mjs` 会核对）：

| 测试文件 | 用例数 | 覆盖 |
|---|---|---|
| `scripts/pi-doctor.test.mjs` | 76 | doctor 全部检查项的正例与逐项变异负例（含补丁身份、运行探针隐私/默认关闭、agentOverrides、权限门禁与沙箱、提示词预算） |
| `scripts/compact-tools-config.test.mjs` | 4 | `compact-tools.json` 的真实解析与真 Pi 加载 |
| `extensions/resident-memory.test.mjs` | 8 | 常驻记忆的清洗、预算、截断与 IO |
| `scripts/magic-context-home.test.mjs` | 4 | Magic Context 的 home 与配置副本解析 |
| `scripts/magic-context-overflow.test.mjs` | 3 | Magic Context 溢出行为 |
| `extensions/pi-safety/undo.test.mjs` | 3 | `/undo` 满额裁剪顺序：恢复最旧快照、恢复后再撤回、目标缺失不写保护快照 |
| `extensions/nixos-lab.test.mjs` | 5 | `nixos-lab` 扩展参数解析、RPC 守卫、`/full` 互斥保护、状态展示与固定 exec 参数 |
| `scripts/docs-commands.test.mjs` | 9 | 文档围栏可粘贴性、验收入口的过滤拒绝、测试清单对账 |
| `scripts/pi-doc-numbers.test.mjs` | 17 | 数字脚本自身（TAP 汇总、Node 发现规则、配置解析） |
| `vendor/pi-codex-exec/bwrap.test.mjs` | 28 | 本地 `pi-codex-exec` 的 `bwrap` 沙箱后端：参数拼装、只读挂载、网络与 offline 开关、凭据备份遮蔽、提权负例 |

单独重跑某一个文件只需要点名它，例如 `node --test scripts/pi-doctor.test.mjs`。

## 日常运行验收（opt-in，2026-11-22 本机记录）

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
# 默认只显示说明，无文件/进程/模型请求。
node scripts/pi-runtime-probe.mjs
# 显式启用；也可加 --agent-dir "$HOME/tmp/尚不存在的目录名"。
timeout 60 node scripts/pi-runtime-probe.mjs --yes
```

探针创建并清理 `~/tmp/pi-runtime-probe-*`，独立 HOME、XDG、agent-dir 与知识库目录，
用本机回环假模型端点返回固定文本；不调用云模型。对生产配置、包源码和扩展只有读取。
它复制 defaultTools/codemode 设置，显式加载 CodeMode wrapper、resident、候选路由及
ask-user/subagents/web-access/knowledge，排除 MC、审批、安全快照与桌面扩展；不加载项目上下文，
不读 auth.json、真实 RESIDENT 或生产 system prompt，不写生产 MC 存储与审批日志。
这验证的是所列扩展在隔离启动后的请求面，不能代表当前老会话或被排除扩展的完整工具面。

只输出每个请求的工具名、各 schema 与请求字节数、resident 合成标记布尔值和进程统计。
原始请求仅在内存短暂解析，stdout/stderr 原文均不落盘、不打印；参数错误也不回显路径/内容。
预期 `ok:true`、Pi exit 0、至少一个请求、codemode 存在、每个请求 residentMarker=true。
不要求固定工具名单；升级后将统计与本机上一份记录对比，确认变化来源。

本机本轮运行：Pi 1.7.0；requestBytes=11672，toolBytes=8096；
工具名为 codemode、ask_user_question、subagent、contact_supervisor、subagent_supervisor；
residentMarker=true；Pi exit=0，stderrBytes=95；未请求任何工具调用。
各工具 schema bytes 依次为 1858 / 1790 / 3534 / 454 / 454。
这些是当前隔离实测，后续版本不应把这些数字当断言。

共享运行模块的合成边界记录：hard=1 时第 1 次 read 放行，第 2 次 read 被阻断，
outcome=hard-blocked；depth=1/maxDepth=1 时 blocked=true；默认允许 ambient，extensions=[] 禁用。
这些是实际已装 pi-subagents 纯函数结果，输出 evidence 明确标记 shared-runtime-functions-only。
**父会话已执行真实 child 验收（2026-11-22），剩余项仍在下方 TODO。**

用临时角色 `agents/probe-budget.md`（`toolBudget: {"soft":1,"hard":1,"block":["read"]}`，只读工具面，
模型 `magpie/auto/deepseek-v4.1-flash`）跑同一任务“读两个文件的前 5 行”，两次运行结果一致：

- 前台（`subagent` 单 child，run 87348db6）：`status=completed exit=0`，`model=magpie/auto/deepseek-v4.1-flash:off`，
  `usage input=1653 output=888`；child 自述第一次 read 成功、第二次被 `soft limit 1 / hard 1` 阻断，
  并明确说明不是文件缺失或权限问题。
- 后台（async，run 2d8a9db2）：5.5 秒完成，同一结论，仍在预算处被阻断。
- 完成回执带 `acceptance: status=attested` 与 `commands=2(pass=1 notRun=1)`，与实际一次成功一次未执行相符。

**TODO（仍需隔离 HOME 才能覆盖）：**
1. 隔离 HOME/agent-dir + 本地假模型端点下的 `maxSubagentDepth` 拒绝（合成 child 再请求一层委派）。
2. 用只注册合成工具/标记的扩展比较前后台实际继承，再以 `extensions=[]` 复验（前后台 ambient 行为可能不同）。
3. 知识库短读/锁竞争/缺 QML/完整恢复，以及宿主 Node 版本的崩溃区间是否命中本机。

日志只汇总数字、工具名与布尔值，原始 prompt、工具结果与记忆正文不输出；探针角色用完即删。

本次未证明真实 child 执行、知识库短读/锁竞争/原生 QML/完整恢复或生产生命周期。
宿主是 Nix Pi 1.5.2，外部编译用 shell Node v24.21.0；未据此直接判定原生依赖退出风险已消除。


## 1. Pi 本体

**版本策略**：`pinned`，当前 **1.7.0**（`settings.json` 的 `lastChangelogVersion`）。二进制由 NixOS 提供
（`/etc/nixos/flake.nix` 的 `llm-agents.packages.${system}.pi`），**不要**用 `npm install -g` 覆盖，
否则 PATH 上会出现两个版本、Nix 代际回滚也带不回来。

**升级命令**：

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
grep -n 'lastChangelogVersion' settings.json
readlink -f "$(command -v pi)"
cd /etc/nixos
sudo nix flake update llm-agents
sudo nixos-rebuild switch --flake "/etc/nixos#nixos"
```

HM 是这个 flake 里的一个 NixOS 模块，所以一次 `switch` 同时更新系统代际与 HM 代际；
不要另外跑 `home-manager switch`（本机没有那个 CLI）。

**升级后检查**：

```bash
set -euo pipefail
pi --version
readlink -f "$(command -v pi)"
cd "$HOME/.pi/agent" && node scripts/pi-doctor.mjs
```

判据：`pi --version` 是你要的那一版；`command -v pi` 是 `~/.local/bin/pi`，它指向本仓库的
`scripts/pi` 包装器，包装器再 exec `/run/current-system/sw/bin/pi`（`readlink -f /run/current-system/sw/bin/pi`
才应指向 `/nix/store/...`）；doctor 无 FAIL。这是本机的预期形态，不要为了看到 `/nix/store` 而绕开包装器：
agent-lab.slice 的限流就装在包装器里。工具名和 schema 字节数按下文「日常运行验收」的隔离请求
实测，不维护跨版本固定工具名单；若 only 模式下工具声明突然膨胀，先查版本与配置解析。

**回滚方案**：切 Nix 代际（见下文「NixOS 代际回滚」），或让 flake 回到上一个 revision 再 `switch`。
之后用 `pi --version`、`readlink -f /run/current-system/sw/bin/pi`、`node scripts/pi-doctor.mjs` 复核。

## 2. npm 插件

**版本策略**：`pinned`，清单在 `settings.json` 的 `packages`，实际安装目录 `~/.pi/agent/npm/node_modules/`。
当前：pi-web-access 0.48.0、pi-ask-user 0.17.0、pi-atelier 0.16.0、pi-subagents 0.88.1、
pi-compact-tools 0.16.6、pi-powerpoint 1.0.0、pi-knowledge 0.15.0 + 4 补丁。

**升级命令**：一次只改一个条目的版本号，然后重启 Pi（`packages` 在进程启动时读取）：

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
grep -n 'npm:pi-' settings.json
git diff -- settings.json
node scripts/pi-doctor.mjs | grep -E 'packages installed|web-search'
```

**升级后检查**：

- doctor 的 `packages installed` 为 PASS，且没有版本漂移 WARN；
- 插件导出的**工具名**未变（工具名是 `APPEND_SYSTEM.md` 与 `agents/*.md` 的调用契约，改名会静默失效）；
- `web-search fallbackOn` 与 `web-search providers` 仍 PASS：pi-web-access 在加载配置时校验这两项，
  未知值直接抛错（doctor 从已装包源码里提取合法值，所以升级后能直接看出旧配置里的值是否还合法）；
- 有 UI 的插件（如 compact-tools）在终端实看一次渲染效果。

**回滚方案**：把 `packages` 里那一行改回旧版本号，重启 Pi；`git diff -- settings.json` 核对改动只剩那一行。
不要用批量升级命令，一次升全部包会让故障无法归因。

## 3. Magic Context

**版本策略**：`pinned-reason`，当前 **0.49.12**（`vendor/node_modules/@cortexkit/pi-magic-context`，
由 `extensions/magic-context-loader.ts` 加载），存储目录 `~/.pi/agent/magic-context-storage`。

**一键升级到 0.49.87**（退出所有 Pi 后执行，含补丁重放、单测、兼容壳清理与回滚提示）：

```bash
cd "$HOME/.pi/agent" && bash scripts/upgrade-magic-context.sh
```

> 0.49.87 起上游 **移除了** `/context window is full/i` 这条 overflow 模式（0.49.87/0.49.93/0.49.100
> 都没有），而 Pi 的真实溢出错误正是这句话。只升包会让 MC 把溢出当普通失败、不触发压缩，
> 所以 `scripts/patch-magic-context-overflow.py` 必须一起重放；`scripts/magic-context-overflow.test.mjs`
> 就是这条补丁的守门测试，升完必须仍绿。

升级前先读新版 CHANGELOG 里的 **database migration**：它有自己的持久化记忆库，破坏性迁移之后仅退回旧版包，
旧版可能读不了新库。

**升级命令**：先退出所有 Pi 进程，再备份包目录和线上配置（线上配置与仓库副本在本机是同一个 inode，
`cp` 会以「为同一文件」退出 1，所以先用 `test -ef` 判断）：

```bash
set -euo pipefail
if pgrep -x pi > /dev/null; then echo '还有 Pi 在跑，先退出' >&2; exit 1; fi
cd "$HOME/.pi/agent"
tar -C vendor/node_modules/@cortexkit -czf "$HOME/tmp/pi-mc-0.49.12-$(date +%Y%m%d).tgz" pi-magic-context
SRC="$HOME/.config/cortexkit/magic-context.jsonc"
DST="$HOME/.pi/agent/magic-context-config/cortexkit/magic-context.jsonc"
[ "$SRC" -ef "$DST" ] || cp -p -- "$SRC" "$DST"
git status --porcelain magic-context-config
```

然后把新版本装进 `vendor/node_modules/@cortexkit/pi-magic-context`（按 `vendor/` 现有的安装方式，不要改
`~/.pi/agent/npm`），重启 Pi。

**升级后检查**：

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
node scripts/pi-doctor.mjs | grep -E 'magic context|vendor packages'
```

判据：`magic context thresholds` 为 PASS（5 个钉住值：`memory.injection_budget_tokens` 3000、
`execute_threshold_tokens.default` 400000、`dreamer.disable` true、`history_budget_percentage` 0.25、
`historian_timeout_ms` 600000）；`vendor packages` 同时给出已装版本与「declared range and lock file agree」；
再开一个小会话走一次压缩，确认摘要正常。

**回滚方案**：退出 Pi → `tar -xzf` 那份 `.tgz` 到 `vendor/node_modules/@cortexkit/` →
`magic-context-storage/` 用 Restic 还原（见「还原：手工核对再切换」，存储目录操作前必须先退出 Pi，
否则 SQLite WAL 会并发写）→ 配置用 `git restore -- magic-context-config`。
日常备份默认排除 `vendor/`，所以包版本只能靠这份 tar 或 git 记录。

## 4. pi-knowledge 补丁

**版本策略**：`pinned`，当前生产 **0.15.0 + 4 个补丁**（`settings.json` 的 `packages` 写
`npm:pi-knowledge@0.15.0`，已装包上盖的是补丁产物）。受管基线、四补丁与 90 文件身份在
`vendor/pi-knowledge/`；恢复脚本先核对身份再覆盖，doctor 会 FAIL 检出重装后裸包。
来源方案与 npm lock 的 QML optional 限制、隔离构建及两步回滚见
[pi-knowledge-validation.md](pi-knowledge-validation.md)。本节只列升级顺序上的位置：
它排在第 3 项之后：知识库与 Magic Context 共用同一份 `settings.json` 与同一批语料，MC 换版要先定下来。

**升级命令**：改 `settings.json` 的 `npm:pi-knowledge@...` 一行 → 重启 Pi → 重盖补丁产物 →
按知识库文档的隔离验证跑一遍。只改版本行会丢掉补丁。

**升级后检查**：`node scripts/pi-doctor.mjs | grep -E 'packages installed|knowledge'`；
在 Pi 里跑 `knowledge_status` 看 schema 版本；对照知识库文档里的 Markdown 锚点与查询延迟表。

**回滚方案**：改回旧的 `npm:pi-knowledge@...` 并重盖当时的产物（两步都要，只改版本号等于丢补丁），
重启 Pi，再按知识库文档的「回滚」还原 `~/.pi/knowledge` 与 `settings.json`（先还原到新目录、人工核对、再切换）。

## 5. 外部模块：Magpie

**版本策略**：必装，`models.json` 的 `providers.magpie` 指向 `http://127.0.0.1:3425/v1`，judge 与多个角色
都走这条路由。

**升级命令**：按 Magpie 自己的发布流程升级二进制与配置，然后重启服务与本机 Pi 进程。

**升级后检查**：`curl -fsS http://127.0.0.1:3425/v1/models > /dev/null` 能通过；重启 Pi 后开新会话，
首个回复正常（模型解析成功即路由通）；`node scripts/pi-doctor.mjs` 的 `credential references` 仍为 PASS。

**回滚方案**：Magpie 二进制降回上一版本并重启服务；配置侧不用改（`models.json` 只写 baseUrl 与模型 id）。

## 6. 配置文件与角色

**版本策略**：配置跟仓库走（`settings.json`、`AGENTS.md`、`APPEND_SYSTEM.md`、`agents/*.md`、`prompts/*.md`）。

**升级命令**：

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
git add -- settings.json AGENTS.md APPEND_SYSTEM.md
git diff --cached --stat
git commit -m 'config: 升级后调整（一个组件一条提交）'
```

**升级后检查**：

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
git status --porcelain
node scripts/pi-doctor.mjs
```

判据：doctor 的 `permission system`（`@gotgenes/pi-permission-system` 已装且配置含
`shellTools.exec_command`）、`permission rules`、`bwrap sandbox`（`bubblewrap` 可执行）、
`pi-codex-exec`（`~/.pi/vendor/pi-codex-exec` 存在、`zigpty` 原生绑定可加载）、
`pdf parse service`（`/health` 必须返回 JSON `{"ok": true}`，仅端口可达不算通过）、
`APPEND_SYSTEM.md budget`（≤6000 字节）、`subagent roles`（5 个角色均由
`settings.subagents.agentOverrides` 提供模型且能在 `models.json` 解析）、`subagent config`、
`placeholders resolved` 全部 PASS；`rtk availability` 缺失只是可选 WARN，不阻断 PASS；
`git status --porcelain` 只剩你预期的那几个文件。

**回滚方案**：见下文「Git 回滚」。

## 备份：Restic 手工流程

备份必须覆盖三处：`~/.pi/agent`（仓库与 MC 存储）、`~/.pi/knowledge`（知识库）、
`~/.config/cortexkit`（MC 线上配置）。日常的 `scripts/backup-restic.sh` 只带上 `~/.pi/agent` 这一处（还排除 `npm/`、`vendor/`），
**不包含后两处**，所以升级前要单独做一次。

```bash
set -euo pipefail
REPO=/run/media/xy/shandisk/restic-nixos
cd "$HOME/.pi/agent"
if ! bash scripts/backup-restic.sh --ready; then
  echo '备份盘未挂载或仓库不可用，先挂载 /run/media/xy/shandisk' >&2
  exit 1
fi
SUMMARY=$(restic -r "$REPO" backup \
  "$HOME/.pi/agent" "$HOME/.pi/knowledge" "$HOME/.config/cortexkit" \
  --exclude="$HOME/.pi/agent/npm" --exclude="$HOME/.pi/agent/vendor" \
  --exclude="$HOME/.pi/agent/tmp" --exclude="$HOME/.pi/agent/archive" \
  --tag pre-upgrade --json) || { echo "restic backup 失败，退出码 $?" >&2; exit 1; }
SNAP=$(printf '%s\n' "$SUMMARY" | sed -n 's/.*"snapshot_id":"\([0-9a-f]\{64\}\)".*/\1/p')
: "${SNAP:?summary 里没有 snapshot_id，这次备份不能当回滚点}"
printf '%s\n' "$SNAP" > "$HOME/tmp/pi-last-snapshot-id"
echo "本次快照 $SNAP（已写入 ~/tmp/pi-last-snapshot-id）"
restic -r "$REPO" snapshots "$SNAP" --json
```

要点：

- `--ready` 检查盘与仓库（`mountpoint` + 仓库 `config` 文件），返回非零就停下，不要继续备份。
- **退出码含义**：`3` = 源文件读取不全（有文件没读到，快照不完整，**不能当回滚点**）；
  `11` = 仓库已锁定（另一个 restic 正在跑，等它结束再重试）。任何非零都停下，不要拿上一次的 ID 凑数。
- ID 只取本次 `backup --json` 的 `summary.snapshot_id`。不要用 `--latest 1`：restic 默认按 host+paths
  分组，每组各给你一条，你会拿到别的路径的同标签快照。
- 标签写死 `pre-upgrade`，不要写 `pre-upgrade-$(date +%F)`：`--tag` 是精确匹配，带日期的标签再用
  `--tag pre-upgrade` 查会一条都查不到（日期本来就在快照的 `time` 字段里）。
- 备份前退出所有 Pi 进程：SQLite 的 WAL 与向量目录不能被并发写。

成员自查（人眼看输出，缺项就重做备份）：

```bash
set -euo pipefail
REPO=/run/media/xy/shandisk/restic-nixos
SNAP=$(cat "$HOME/tmp/pi-last-snapshot-id")
: "${SNAP:?先把备份公布的 ID 写进 ~/tmp/pi-last-snapshot-id}"
restic -r "$REPO" ls "$SNAP" --json > "$HOME/tmp/pi-snapshot-$SNAP.json"
grep -E '"path":"[^"]*(knowledge\.db|/vectors/|settings\.json|magic-context\.jsonc)"' "$HOME/tmp/pi-snapshot-$SNAP.json"
wc -l < "$HOME/tmp/pi-snapshot-$SNAP.json"
```

要核对的是四类成员都在：`knowledge.db`、`vectors/` 下的向量文件、`settings.json`、`magic-context.jsonc`。
`grep` 没有输出（退出 1）就说明快照不全，重做备份。

## 还原：手工核对再切换

顺序不能反：**退出 Pi → 列成员 → 还原到新目录 → 人工比对 → 才切换**。没有任何一步是脚本替你判断的。

```bash
set -euo pipefail
REPO=/run/media/xy/shandisk/restic-nixos
SNAP=$(cat "$HOME/tmp/pi-last-snapshot-id")
: "${SNAP:?先把要回滚的快照 ID 写进 ~/tmp/pi-last-snapshot-id}"
if pgrep -x pi > /dev/null; then echo '还有 Pi 在跑，先退出再还原' >&2; exit 1; fi
restic -r "$REPO" snapshots "$SNAP" --json
restic -r "$REPO" ls "$SNAP" --json | grep -E 'knowledge\.db|/vectors/|settings\.json|magic-context\.jsonc'
RESTORE="$HOME/tmp/restore-$(date +%s)"
mkdir -p "$RESTORE"
restic -r "$REPO" restore "$SNAP" --target "$RESTORE"
printf '%s\n' "$RESTORE" > "$HOME/tmp/pi-last-restore-dir"
echo "已还原到 $RESTORE（下一步人工核对，别删它）"
```

`restic restore` 默认还原成原绝对路径，所以文件在 `$RESTORE$HOME/...` 下面。人工核对：

```bash
set -euo pipefail
RESTORE=$(cat "$HOME/tmp/pi-last-restore-dir")
: "${RESTORE:?先完成上一步的还原}"
find "$RESTORE$HOME" -maxdepth 4 \( -name 'knowledge.db' -o -name 'settings.json' -o -name 'magic-context.jsonc' \) -print
find "$RESTORE$HOME/.pi/knowledge/vectors" -maxdepth 1 -type f -printf '%s %p\n'
stat -c '%A %U:%G %s %n' \
  "$RESTORE$HOME/.pi/agent/settings.json" "$HOME/.pi/agent/settings.json" \
  "$RESTORE$HOME/.pi/knowledge/knowledge.db" "$HOME/.pi/knowledge/knowledge.db"
sha256sum "$RESTORE$HOME/.pi/agent/settings.json" "$HOME/.pi/agent/settings.json"
diff -u "$RESTORE$HOME/.pi/agent/magic-context-config/cortexkit/magic-context.jsonc" \
  "$HOME/.config/cortexkit/magic-context.jsonc" || true
```

逐条看：文件在不在；向量文件是不是**成套**（数量与升级前记录一致、大小不为 0）；权限是不是仍然只给属主
（`-rw-------` 这类，别出现 `-rw-r--r--`）；`sha256sum` 两行相同说明内容一致；`diff` 的差异是不是你预期的。

核对通过后再切换（切换前再确认一次 Pi 已退出；旧目录改名留底，不要直接删）：

```bash
set -euo pipefail
RESTORE=$(cat "$HOME/tmp/pi-last-restore-dir")
: "${RESTORE:?先完成还原与人工核对}"
if pgrep -x pi > /dev/null; then echo '还有 Pi 在跑，先退出再切换' >&2; exit 1; fi
STAMP=$(date +%Y%m%d%H%M%S)
mv "$HOME/.pi/knowledge" "$HOME/.pi/knowledge.pre-restore-$STAMP"
mv "$RESTORE$HOME/.pi/knowledge" "$HOME/.pi/knowledge"
mv "$HOME/.pi/agent/magic-context-storage" "$HOME/.pi/agent/magic-context-storage.pre-restore-$STAMP"
mv "$RESTORE$HOME/.pi/agent/magic-context-storage" "$HOME/.pi/agent/magic-context-storage"
cp -p "$RESTORE$HOME/.pi/agent/magic-context-config/cortexkit/magic-context.jsonc" \
  "$HOME/.pi/agent/magic-context-config/cortexkit/magic-context.jsonc"
cp -p "$RESTORE$HOME/.pi/agent/settings.json" "$HOME/.pi/agent/settings.json"
cd "$HOME/.pi/agent" && node scripts/pi-doctor.mjs
```

验收（`pi-doctor` 无 FAIL、开一个新会话搜索/压缩正常）通过后再删 `*.pre-restore-$STAMP`；不通过就把旧目录
改回来，旧目录就是你的回滚点。

## Git 回滚

先 `cd` 进仓库并在同一个仓库里执行，`set -euo pipefail` 保证失败即停。先用 `git status` 与
`git diff --stat`（或 `git show --stat HEAD`）核对范围，再把文件名换成你要回滚的那个。

未提交的改动（工作树回到索引里的版本）：

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
git status --porcelain
git diff --stat
git restore -- AGENTS.md
git status --porcelain
```

已提交的改动（以 commit 为回滚单位，不要在会话里手改回来）：

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
git show --stat HEAD
git revert --no-edit HEAD
git log --oneline -3
```

不要写 `git checkout --` 加尖括号占位符的形式：尖括号是重定向，`bash -n` 都过不了。
用 `git restore -- "$FILE"`，文件名先赋给变量。

## NixOS 代际回滚

两点前提：`nix-env --list-generations --profile /nix/var/nix/profiles/system` 不加 `sudo` 会因
`system.lock` 权限被拒；本机没有 `home-manager` CLI（HM 只作为 flake 里的 NixOS 模块引入），HM 代际
只能读 `~/.local/state/nix/profiles/home-manager-编号-link` 这些链接，不要照抄 `home-manager generations`。

回滚前先**只做比较，不改系统**。本机的 `nixos-rebuild` 是 nixos-rebuild-ng 26.05：

```bash
set -euo pipefail
readlink -f /nix/var/nix/profiles/system
ls -l /nix/var/nix/profiles/ | grep 'system-[0-9]'
```

人工判据：`system` 指向的代际号必须是上面列表里**最大**的那个。若不是（之前回滚过，存在比当前更新的代际），
`nixos-rebuild test --rollback` 会把你送到那个更新的一代而不是上一代（它对 `test`/`build` 取「非当前代际里
id 最大的那一代」），这种情况不要用 `--rollback`，直接跳到下面「跳到指定代际」的写法。

不要用 `ls -l /nix/var/nix/profiles/ | grep -E 'system(-[0-9]+)?-link' | tail -3` 判断：`system -> …`
这一行排在名称序第一位，`tail -3` 会把它截掉，看不到当前指向。

回上一代（`--rollback`）：

```bash
sudo nixos-rebuild test --rollback
```

`test` 只切当前系统、不写 boot 默认项，所以这里是**验收点**，通过后再落盘：

```bash
set -euo pipefail
pi --version
readlink -f "$(command -v pi)"
cd "$HOME/.pi/agent" && node scripts/pi-doctor.mjs
```

```bash
sudo nixos-rebuild switch --rollback
```

跳到指定代际（`--rollback` 没有「回第 N 代」的参数，也不能写成 `--rollback 188`）：

```bash
set -euo pipefail
GEN=188
readlink -f "/nix/var/nix/profiles/system-$GEN-link"
ls "/nix/var/nix/profiles/system-$GEN-link"
sudo "/nix/var/nix/profiles/system-$GEN-link/bin/switch-to-configuration" test
```

`GEN` 是变量，先赋值再用；尖括号占位符会被 shell 当成输入重定向，命令直接不执行。第一步之后同样是验收点
（`pi --version`、`pi-doctor`、关键服务），通过后再固定成新代际：

```bash
set -euo pipefail
GEN=188
sudo nixos-rebuild switch --store-path "$(readlink -f "/nix/var/nix/profiles/system-$GEN-link")"
```

`switch --store-path` 会先 `nix-env -p /nix/var/nix/profiles/system --set` 再激活，所以它会成为一代真正的
回退点；它与 `--rollback` 互斥，不要两个一起写。**不要**先 `nix-env --switch-generation` 再从
`/run/current-system` 执行 `switch-to-configuration`：那条命令会把正在运行的新系统再激活一遍。

HM 回滚要切 profile 再跑该代际的 activate（只切链接不会激活）：

```bash
set -euo pipefail
nix-env --list-generations --profile "$HOME/.local/state/nix/profiles/home-manager" | tail -5
GEN=42
nix-env --switch-generation "$GEN" --profile "$HOME/.local/state/nix/profiles/home-manager"
"$HOME/.local/state/nix/profiles/home-manager/activate"
```

`GEN` 先按上一行看到的编号赋值。`set -euo pipefail` 保证切代失败时不会去激活仍指向当前代际的 profile。

**`nh clean` 会吃掉回滚余地**：本机用 `nh clean all` 清代际，默认 `-k 1`、`-K 0h`，跑完只剩当前代际，
`--rollback` 与那一代的 `system-编号-link` 同时失效（旧代际的 store path 会被 gc）。要给回滚留余地就用
`nh clean all -k 5 -K 30d`，或在升级验收通过前先不清理。清理前后都看一眼
`ls -l /nix/var/nix/profiles/ | grep 'system-[0-9]'`。

## 人工核对清单

每条都是「跑这条命令，看这个输出，不符合就回滚」：

1. `node scripts/pi-doctor.mjs` → 0 FAIL、退出码 0（PASS/WARN 计数取 `node scripts/pi-doc-numbers.mjs` 的输出）。
2. `bash scripts/run-tests.sh` → 每个测试文件全绿、退出码 0。
3. `git status --porcelain` → 只有你改的那几个文件。
4. `bash scripts/backup-restic.sh --ready` → 退出码 0（盘与仓库可用）。
5. 备份后 `restic -r "$REPO" snapshots "$SNAP" --json` → `id`/`hostname`/`paths`/`tags` 是本次这一条。
6. `restic -r "$REPO" ls "$SNAP" --json | grep -E 'knowledge\.db|/vectors/|settings\.json|magic-context\.jsonc'`
   → 四类成员都有输出。
7. 还原后 `find "$RESTORE$HOME" -maxdepth 4 \( -name 'knowledge.db' -o -name 'settings.json' \) -print`
   → 文件都在新目录里。
8. `stat -c '%A %U:%G %s %n'` 比对还原文件与原文件 → 权限集合不变、大小合理。
9. `sha256sum` 比对 `settings.json` → 两行相同（内容一致）。
10. 切换前 `pgrep -x pi` → 无输出（Pi 已退出）。
11. `readlink -f /nix/var/nix/profiles/system` 与 `ls -l /nix/var/nix/profiles/ | grep 'system-[0-9]'`
    → 当前代际就是最大代际，否则改用「跳到指定代际」。
12. `pi --version`、`readlink -f /run/current-system/sw/bin/pi` → 版本与路径都是你要的那一版
    （`command -v pi` 仍应是 `~/.local/bin/pi` → 本仓库 `scripts/pi` 包装器）。

## 暂缓升级的情形

- 正在跑长任务或跨模块工作流：等它交付归档再升。
- Magic Context 发布数据库迁移且还没做冷备。
- 系统里还有未定位的异常（偶发超时、某个工具报错）：先查清现状。
- 锁定理由仍然成立（例如 `pi list` 在当前 Pi 版本会补装包）。
- 备份盘不可用（`--ready` 非零）或上一次备份退出码是 3/11。

## 旧会话与新配置

`settings.json` 在进程启动时读取，`/reload` 只重载扩展与角色，不重读 settings；改配置后要新起进程。
工具面每轮按当前设置重算，旧会话 resume 后拿到的是当前工具集，但历史里「直接调 `read`」这类用法会被模仿，
可能得到 tool not found。规整做法是用 `/new` 起新会话，把要交接的内容贴进去。
