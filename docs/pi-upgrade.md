# 升级与回滚

原则：**一次只升一个组件，升完立刻验收，未通过立刻回滚**。Pi ↔ 插件 ↔ Magic Context ↔ 知识库 ↔ Magpie 之间有隐式依赖，同时升多个版本时异常无法定根因。

体检入口只有一条命令，升级前后各跑一次并保存输出：

```bash
set -euo pipefail
cd ~/.pi/agent
node scripts/pi-doctor.mjs                                     # 人读
mkdir -p "$HOME/tmp"
REPORT=$(mktemp "$HOME/tmp/doctor-$(date +%Y%m%dT%H%M%S)-XXXXXX.json")
node scripts/pi-doctor.mjs --json > "$REPORT" || exit "$?"     # 每次独立存档，保留升级前后报告
test -s "$REPORT" || { echo "体检存档为空：$REPORT" >&2; exit 1; }
printf '体检报告：%s\n' "$REPORT"
node scripts/pi-doctor.mjs --modules core | tail -1             # 分组复核
node scripts/pi-doctor.mjs --modules memory | tail -1
```

`pi-doctor` 只读：存档块开启 `set -euo pipefail`，Node 失败或报告为空都会立即非零退出，
只有成功生成非空报告才打印存档位置。它不安装、不下载、不写配置，也**不调用 `pi list`**（Pi 1.5.2 上该命令会按 `settings.json` 补装缺失包，属于写操作）。包状态直接读 `npm/node_modules/<pkg>/package.json`。退出码 0 = 无 FAIL，1 = 有 FAIL，2 = 参数错误。WARN 不阻断交付，但每条都要能解释。

## 验收：一次跑完全部负例

doctor 的每个 FAIL 都有一条对应的负例（把配置改坏后必须真报 FAIL），常驻记忆另有自己的单测。复跑全部负例只需一条命令（仓库里有 8 个 `*.test.mjs`，`git ls-files '*.test.mjs'` 可对账，`scripts/docs-commands.test.mjs` 会断言这份清单与仓库一致）：

```bash
cd ~/.pi/agent && bash scripts/run-tests.sh          # 显式入口：只取 git 跟踪的 8 个测试文件
```

同一个清单展开写（与 `run-tests.sh` 等价，方便单独跑某一个）：

```bash
cd ~/.pi/agent && node --test scripts/pi-doctor.test.mjs scripts/compact-tools-config.test.mjs \
  extensions/resident-memory.test.mjs scripts/magic-context-home.test.mjs \
  scripts/magic-context-overflow.test.mjs extensions/pi-approval/approval.test.mjs \
  scripts/docs-commands.test.mjs scripts/pi-doc-numbers.test.mjs
```

**跑测试用 `bash scripts/run-tests.sh`；不要把不带参数的 `node --test` 当验收命令。**
Node 24 的测试发现不看 `.gitignore`（只跳过 `node_modules` 与点目录），所以 `backups/` 里的
归档也会被扫进去。那个归档里的 `magic-context-overflow.test.mjs` 引用了备份时没带上的 vendor
chunk，裸跑会以 `ERR_MODULE_NOT_FOUND` 退出 1；另一个归档测试能跑通，但会把它的用例算进总数：
两种情况下报出来的数字都与本仓库的 8 个测试文件无关（当时实测 121 通过 / 1 失败，
其中 14 条来自归档）。
本轮把归档里这两个测试文件重命名为 `*.test.mjs.bak`（只改名字，内容一字未动，仍是完整的恢复资产）：

```bash
cd ~/.pi/agent/backups/pi-baseline-20261113-143834
for f in scripts/magic-context-overflow.test.mjs extensions/pi-approval/approval.test.mjs; do
  test -f "$f" && mv "$f" "$f.bak"
done
```

现在裸 `node --test` 与 `run-tests.sh` 跑的是同一批文件、同一份总数；`node scripts/pi-doc-numbers.mjs`
的 `== discovery` 一节按 Node 自己的发现规则把这件事变成一条闸门：出现多余文件、
或清单里的文件不在这些规则里，脚本就退出 1，而不是只在报告里列一行。规则是 Node v24.21.0
逐文件实测的：文件名形状 `*.test`/`*-test`/`*_test`/`test-*`/`test` 加 `test/**`（含 `tmp/`），
**扩展名是 `js/cjs/mjs`，启用类型剥离时再含 `ts/mts/cts`**（`.jsx/.tsx` 不在发现范围内），
只跳 `node_modules` 与点目录；`test-*` 是通配而不是 `test-?`，`test-.mjs` 也算。
`scripts/pi-doc-numbers.test.mjs` 里有一条用例把同一组文件名交给真正的 `node --test`，
分别在默认模式和 `--no-experimental-strip-types` 下与 walker 逐项对齐。

**跑测试的唯一入口是 `bash scripts/run-tests.sh`，它会拒绝会隐藏用例的过滤参数**：
`NODE_OPTIONS=--test-name-pattern=…`（匹配不到任何用例时 Node 把**文件**当一条通过用例，
于是打印 `8/8` 并退出 0）、`--test-only`（没有 `only` 标记时就什么都不跑）、
`--test-skip-pattern`、`--test-shard` 与 `--experimental-test-tag-filter` 都会被拒（退出 2），
含 `NODE_OPTIONS` 的引号和拼接引号形式；`--help` / `--version` 等提前退出模式也会被拒。
入口只接受 `--test-reporter=tap`、`--test-reporter=spec` 和 `--no-experimental-strip-types`；
`NODE_OPTIONS` 只允许空值或单个 `--no-experimental-strip-types`，其他选项失败关闭。
入口还会拒绝任何非空的 `NODE_TEST_CONTEXT`（包括 `1`、`child-v8`）：这是 Node 内部测试
worker 的标记，继承它会打印 `skipping running files` 并退出 0。最终输出还必须带非零用例汇总，
没有汇总或用例数为零都退出非零；测试临时输出只放在 `~/tmp`。
要跑子集就点名文件，不要拿它的数字当整个套件。

| 文件 | 用例数 | 覆盖的检查 | 负例来源 |
|---|---|---|---|
| `scripts/pi-doctor.test.mjs` | 62 | doctor 全部 28 个检查项 | 基线 3 条 + 逐项变异，含 F4–F10、C2/C4–C7、第六轮四项、第七轮 C4/C6 与第八轮 C4/C6 的形状（百分号编码 + 畸形转义、前导零与 build metadata） |
| `extensions/resident-memory.test.mjs` | 8 | 常驻记忆的清洗/预算/截断/IO | F2（budget=1/3、emoji 码点）、F3（注释与 frontmatter 交错）、C1（budget=86/109、空 frontmatter） |
| `scripts/compact-tools-config.test.mjs` | 4 | `compact-tools.json` 的真实解析 + 真 Pi 加载 | F16（`subagents_enable` 必须在排除名单里） |
| `scripts/magic-context-home.test.mjs` | 4 | Magic Context 的 home/配置副本解析 | — |
| `scripts/magic-context-overflow.test.mjs` | 3 | Magic Context 溢出行为 | — |
| `extensions/pi-approval/approval.test.mjs` | 19 | 审批判定与 judge 接线 | — |
| `scripts/docs-commands.test.mjs` | 34 | 文档源码及渲染后的 Bash 语法、粘贴规则、真实 Git HEAD/索引恢复、Node 环境与过滤入口、Nix/HM 失败路径、Restic 本次成功 ID 与非零退出、知识库 schema/列/FTS/向量与三处包 pin 闸门、配置原子替换、向量隔离、报告独立存档与生产目录清理 | review-3 原负例；review-sol-2：NODE_TEST_CONTEXT、零汇总、PYTHONOPTIMIZE、部分路径、缺失/短读/错配向量、同秒报告与隔离变量遗留；review-sol-3：快照向量成员、链接配置捕获与篡改、缺 MC 文件和报告生成失败 |
| `scripts/pi-doc-numbers.test.mjs` | 17 | 数字脚本本身：TAP 汇总（含数字对不上）、声明数 > 执行数、Node 发现规则（与真 `node --test` 逐项对齐）、配置解析、空选择、window 数字 | C13（`# fail` 缺失/空清单/缺配置/`--test-name-pattern` 藏掉用例仍退出 0）；第八轮的 `.ts/.mts/.cts` 与 `test-*` |
| **合计** | **151** | | |

doctor 本身：默认 28 项（`24 PASS / 4 WARN / 0 FAIL`，退出码 0），拆开跑是
`--modules core` 22 项、`--modules memory` 5 项、`--modules magpie` 1 项，三者相加 = 28
（同一个脚本的输出，能相互对账）。

退回旧代码时这些用例会红（例如 F7 的 `local embedding` 在旧版只报 WARN，负例会得到 `'WARN' !== 'FAIL'`），所以“绿”不是空转。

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
node ~/.pi/agent/scripts/pi-doctor.mjs | grep -E 'magic context|vendor packages'
```

判据：doctor 的 `magic context thresholds` 为 PASS（5 个钉住值：`memory.injection_budget_tokens` 16000、`execute_threshold_percentage` 60、`protected_tokens` 96000、`history_budget_percentage` 0.25、`historian_timeout_ms` 600000）；`vendor packages` 同时给出已装版本与「declared range and lock file agree」（这个检查项从 `magic context package` 改名而来，按旧名字 `grep` 会什么都查不到）；开一个小会话走一次压缩，确认摘要正常。

**回滚**：Restic 还原 `magic-context-storage/`（在备份范围内），退出 Pi 后再还原；`vendor/` 与 `~/.config/cortexkit` 不在日常备份里（见「Restic 快照」的排除说明），包版本靠 git 或升级前的手工快照。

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

**回滚**：用变量指文件，不要写尖括号占位（`<file>` 会被 shell 当成输入重定向，命令根本跑不起来）。下面两段是**二选一**，不要连着粘贴：第一段只丢未提交的改动，第二段会多回退一条提交。

未提交的改动（工作树回到索引里的版本）：

```bash
cd ~/.pi/agent
git diff --stat                          # 先看改了哪些
FILE=AGENTS.md                           # 换成要回滚的那个文件
git status --short -- "$FILE"
git restore -- "$FILE"
```

已提交的改动（以 commit 为回滚单位；不在会话里手改回来）：

```bash
cd ~/.pi/agent
SHA=HEAD                                 # 换成要回退的那次提交
git show --stat "$SHA"                   # 先确认这条提交只含要回滚的改动
git revert --no-edit "$SHA"
```

不要写 `git checkout -- <path>`：尖括号同样会失效，用 `git restore -- "$FILE"`。

## Restic 快照

升级前对状态目录做一次带标签的快照。仓库路径是 `/run/media/xy/shandisk/restic-nixos`（与 `scripts/backup-restic.sh` 里的 `$RESTIC_REPOSITORY` 同一处），命令必须显式带 `-r`：交互 shell 里没有 `RESTIC_REPOSITORY`，省略它 restic 只会报 `Fatal: Please specify repository location (-r or --repository-file)`（实测 restic 0.18.1）。备份盘没挂载时先用脚本的 `--ready` 判一下。

```bash
# 任何一步失败就停：旧版没有这个，`restic backup` 非零退出后整块仍打印旧 ID、退出 0；
# Python 闸门失败时立即停止；PYTHONOPTIMIZE 不会关闭这些显式检查。
set -euo pipefail
REPO=/run/media/xy/shandisk/restic-nixos
# `--ready` 失败（介质没人、仓库不可用）时显式退出：旧版把它的退出码丢了，预检失败仍然接着跑
# `restic backup`，看到的是 restic 自己的 Fatal 而不是“备份盘没挂”。
if ! ~/.pi/agent/scripts/backup-restic.sh --ready; then
  echo "备份盘未挂载或仓库不可用，先处理介质再备份" >&2
  exit 1
fi
# 取本次 backup 的 summary，不能重新查询“最新”：旧快照的时间可能偏到未来。
unset SNAP
GATES=$HOME/.pi/agent/scripts/pi-upgrade-gates.py
for source in "$HOME/.pi/agent" "$HOME/.config/cortexkit"; do
  test -d "$source" || { echo "缺少备份源：$source" >&2; exit 1; }
done
test -s "$HOME/.config/cortexkit/magic-context.jsonc" || { echo "缺少非空 Magic Context 配置" >&2; exit 1; }
BACKUP_SNAP=$(restic -r "$REPO" backup ~/.pi/agent ~/.config/cortexkit --tag pre-upgrade --json | python3 "$GATES" summary)
# backup 退出 3（源文件读取不全）仍可能生成不完整快照和 summary；pipefail 使赋值失败并停止。
# 退出 11 表示仓库被锁，同样停止；不能只靠“出现 summary”判定成功。
# 空 ID 会让后面的 restore 用错快照（Python 已显式拒绝，这里再防一次变量为空）
: "${BACKUP_SNAP:?没有拿到本次完整备份的 ID}"
restic -r "$REPO" snapshots "$BACKUP_SNAP" | grep -F 'pre-upgrade' >/dev/null
restic -r "$REPO" snapshots "$BACKUP_SNAP" | grep -F '/home/xy/.pi/agent' >/dev/null
restic -r "$REPO" snapshots "$BACKUP_SNAP" | grep -F "$(hostname)" >/dev/null
restic -r "$REPO" snapshots "$BACKUP_SNAP" --json | python3 "$GATES" snapshot "$(hostname)" pre-upgrade "$BACKUP_SNAP" "$HOME/.pi/agent" "$HOME/.config/cortexkit" >/dev/null
SNAP=$BACKUP_SNAP
: "${SNAP:?没有完成本次备份}"
echo "$SNAP"
```

标签只写 `pre-upgrade`，不要写成 `pre-upgrade-$(date +%F)`：restic 的 `--tag` 是精确匹配，带日期的标签再用 `--tag pre-upgrade` 查会一条都查不到。日期本来就在快照的 `time` 字段里。

备份前要求两处源目录都存在，且 `~/.config/cortexkit/magic-context.jsonc` 是非空文件；
还原后也逐文件核对这份配置，目录名存在不能证明配置已保存。备份后用 JSON 校验本次 ID 的完整路径集、host 和 tag，
全部通过后才发布 `$SNAP`。Restic 对部分缺失路径可能只打印 `does not exist, skipping`
却退出成功，单靠退出码和 agent 路径命中不足以证明双路径备份完整。
共享闸门源码是 `scripts/pi-upgrade-gates.py`，所有判断都用显式 `if` 与 `sys.exit`，
`PYTHONOPTIMIZE=1` 下仍拒绝错误 ID、`latest`、host、tag 与路径；Bash 块中不嵌入 Python。

`--latest 1` 单独用会返回**多条**：restic 默认按 host+paths 分组，`/home/xy/.pi/agent` 与
`~/.pi/agent/magic-context-storage`、`~/.pi/knowledge` 这些路径各成一组，每组都给你一条。实测
（本地临时仓库，两个不同路径各备份一次）：`restic snapshots --latest 1 --json` 返回两
条，`--group-by host,paths` 则把两组分开打印成 `snapshots for (host [nixos], paths
[...])`（带 `--json` 时是 `[{group_key, snapshots:[…]}]`，不是快照数组）。
创建备份及紧接着的回滚始终用本次成功 `backup --json` 的 `summary.snapshot_id`，不按时间重新查询。
下方回滚块要求 `$SNAP` 已存在；换 shell 时只能填入此前整块退出 0 后记录的成功 ID。
未来时间的旧快照与 exit 3 留下的不完整快照都不能凭“同标签最新”充当本次回滚点。

**日常备份不含 Magic Context 回滚所需的两处**：`scripts/backup-restic.sh` 用 `--exclude="$HOME/.pi/agent/vendor"` 把 MC 包本体（含 `pi-magic-context`）排除了，`~/.config/cortexkit` 也不在它列举的备份路径里（只备份了 `.config/{niri,clavis,magpie,fish,kitty,fcitx5,herdr}`）。因此 MC 的回滚是两段：`magic-context-storage/` 从 Restic 恢复；包版本与配置靠 git（`extensions/`、`magic-context-config/cortexkit/magic-context.jsonc`、`settings.json` 的 `packages` 条目）或升级前的手工快照。升级前把线上配置同步回仓库副本，这样 git 里才有可回滚的那份：

```bash
set -euo pipefail                # `cp` 失败（返回 9）就停：旧版下一行 `git status` 成功，整块退出 0
SRC=~/.config/cortexkit/magic-context.jsonc
DST=~/.pi/agent/magic-context-config/cortexkit/magic-context.jsonc
# 本机这两处是**同一个文件**（`stat -L -c '%d:%i'` 两行同为 `66309:28578829`，`test -ef` 成立，
# 是硬链接），所以 `cp SRC DST` 只会得到 `cp: '…' 与 '…' 为同一文件` 并退出 1。
# 先判同 inode：已经是同一个文件就什么都不用做，不是才复制。
if [ "$SRC" -ef "$DST" ]; then
  echo "$SRC 与 $DST 是同一个文件，无需同步"
else
  cp -- "$SRC" "$DST"
fi
git -C ~/.pi/agent status        # 两处副本一致后再升级（上一行成功才算数）
```

回滚时先还原到临时目录核对，再覆盖回原位；不要直接覆盖正在被 Pi 使用的数据库：

```bash
set -euo pipefail                      # 任何一步失败就停，下面的替换不会带着半成品执行
REPO=/run/media/xy/shandisk/restic-nixos   # 单独执行这段时也要有；交互 shell 里没有 $RESTIC_REPOSITORY
# 保留备份块已经确认的本次 ID。缺失时中止；不能重新挑一个时间更晚的旧快照。
: "${SNAP:?先执行备份块；换 shell 时填入该块退出 0 后保存的成功 ID}"
GATES=$HOME/.pi/agent/scripts/pi-upgrade-gates.py
restic -r "$REPO" snapshots "$SNAP" --json | python3 "$GATES" snapshot "$(hostname)" pre-upgrade "$SNAP" /home/xy/.pi/agent /home/xy/.config/cortexkit
: "${SNAP:?没有本次成功 ID}"
echo "$SNAP"
# 复核这条快照自己的 tags、paths 与 host（不是根据分组名猜的；0.18.1 里查单条是 snapshots ID，
# 没有 `snapshot` 这个子命令，输出带 Host 列）
restic -r "$REPO" snapshots "$SNAP" | grep -F 'pre-upgrade'
restic -r "$REPO" snapshots "$SNAP" | grep -F '/home/xy/.pi/agent'
restic -r "$REPO" snapshots "$SNAP" | grep -F "$(hostname)"
# 还原到一个**本次新建的空目录**：restic restore 不删除目标里快照没有的文件，固定用
# /tmp/restore 时上一次还原留下的文件会冒充这一次的产物，再用 `ls` 看目录名就更容易被骗。
mkdir -p "$HOME/tmp"
TMPROOT=$(mktemp -d "$HOME/tmp/pi-restore.XXXXXX")
restic -r "$REPO" restore "$SNAP" --target "$TMPROOT"
# 逐个**文件**证明产物存在，不看 `ls` 的目录列表：
test -s "$TMPROOT/home/xy/.pi/agent/AGENTS.md"
test -s "$TMPROOT/home/xy/.pi/agent/settings.json"
test -s "$TMPROOT/home/xy/.config/cortexkit/magic-context.jsonc"
test -d "$TMPROOT/home/xy/.pi/agent/magic-context-storage"
echo "还原到 $TMPROOT，核对完再覆盖原位；$TMPROOT 用完确认后再删"
cd ~/.pi/agent && git status          # 确认没有未提交改动被覆盖
```

`$SNAP` 是变量，不是占位符：写成 `restore 快照的短 ID` 一类的尖括号占位会被 shell 当成输入重定向。

## Nix 代际

```bash
sudo nixos-rebuild list-generations | tail -5        # 系统代际（root 的 system profile）
nix-env --list-generations --profile ~/.local/state/nix/profiles/home-manager | tail -5   # HM 代际
```

两点前提：`nix-env --list-generations --profile /nix/var/nix/profiles/system` 不加 `sudo` 会因 `system.lock` 权限被拒；本机没有 `home-manager` CLI（HM 只作为 flake 里的 NixOS 模块引入），所以 HM 代际只能读 `~/.local/state/nix/profiles/home-manager-N-link` 这些链接，不要照抄 `home-manager generations`。

系统回滚分两种：回上一代用 `--rollback`；跳到更早的某一代用那一代自己的 `system-编号-link`（把“编号”换成代际号）。本机的 `nixos-rebuild` 是 **nixos-rebuild-ng 26.05**（`readlink -f "$(command -v nixos-rebuild)"` → `/nix/store/bfmy3lkvwjd00pspa874jn4s7sbizv2d-nixos-rebuild-ng-26.05/bin/nixos-rebuild`），下面的行为都是从它的 help 与 Python 源码核过的，不是按旧版 nixos-rebuild 的印象写的。

**回上一代（`--rollback`）**

先**只做比较**，不改系统；这一步不过就不要跑后面的 `--rollback`：

```bash
readlink /nix/var/nix/profiles/system                # 当前代际，例如 system-189-link
ls -d /nix/var/nix/profiles/system-[0-9]*-link | sort -V | tail -1   # 最高代的链接
CUR=$(readlink /nix/var/nix/profiles/system | sed 's|.*system-\([0-9]\{1,\}\)-link|\1|')
TOP=$(ls -d /nix/var/nix/profiles/system-[0-9]*-link | sed 's|.*system-\([0-9]\{1,\}\)-link|\1|' | sort -n | tail -1)
# 两个查询同时失败（profile 不存在、权限不够、ls 什么都没匹配到）时 CUR 与 TOP 都是空串，
# `case "$CUR$TOP" in *[!0-9]*)` 对空串不匹配，旧版就打印 `current= highest=` 并退出 0。
if [ -z "$CUR" ] || [ -z "$TOP" ]; then
  echo "无法读出代际编号（CUR='$CUR' TOP='$TOP'）；先确认 /nix/var/nix/profiles/system 存在" >&2
  exit 1
fi
case "$CUR$TOP" in
  *[!0-9]*) echo "无法从代际链接解析编号（CUR=$CUR TOP=$TOP）" >&2; exit 1 ;;
esac
echo "current=$CUR highest=$TOP"
if [ "$CUR" != "$TOP" ]; then
  echo "当前不是最高代：test --rollback 会跳到 $TOP 而不是上一代，改用下面的 GEN 写法" >&2
  exit 1
fi
```

比较过了才跑第一步（`test` 只切当前系统，不写 boot 默认项）：

```bash
sudo nixos-rebuild test --rollback
```

这一步之后必须**停下来验收**，通过后再落盘：

```bash
pi --version
node ~/.pi/agent/scripts/pi-doctor.mjs      # 期望 0 FAIL
# 再确认关键服务，没问题才执行下一段
```

实际激活的是哪一代，看 `test` 的产物，不看 system profile：

```bash
# `test` 只把一代激活成当前系统，**不改** `/nix/var/nix/profiles/system`（改 profile 是
# switch/boot 做的），所以读 profile 看不到任何变化。验收要比对 `/run/current-system`。
CUR=$(readlink /nix/var/nix/profiles/system | sed 's|.*system-\([0-9]\{1,\}\)-link|\1|')
if [ -z "$CUR" ] || [ "$CUR" -lt 2 ] 2>/dev/null; then
  echo "无法解析当前代际（CUR='$CUR'），无法确认激活的是哪一代" >&2
  exit 1
fi
# 期望的那一代**不是** `CUR-1`：已装的 nixos-rebuild-ng 26.05 里 `test --rollback` 走
# `rollback_temporary_profile`（nix.py:614），它遍历 `get_generations_from_nix_env` 的**升序**代际
# 列表（nix.py:487-490 按 id 排序），把每个非当前代际依次赋给 previous_gen_id 且不 break，所以
# 选中的是**非当前代际里 id 最大的那一代**。代际是 `18,22*` 时它选 18，而不是 22-1=21（21 不存在）
# ——按 `CUR-1` 检查会把一次正确的激活判成“不是上一代”。
PREV=$(ls -d /nix/var/nix/profiles/system-[0-9]*-link 2>/dev/null \
  | sed 's|.*system-\([0-9]\{1,\}\)-link|\1|' | grep -vx "$CUR" | sort -n | tail -1)
if [ -z "$PREV" ]; then
  echo "找不到非当前的代际（CUR=$CUR）：没有可回退的目标，激活结果无法核对" >&2
  exit 1
fi
ACTIVE=$(readlink /run/current-system)                                   # 实际运行的 store path
# 两个 `readlink` 都失败时旧写法打印 `active= want=` 并退出 0（空串等于空串），
# 也就是“什么都没读到”被当成了“激活正确”。
if [ -z "$ACTIVE" ]; then
  echo "读不到 /run/current-system：无法确认实际激活的是哪一代" >&2
  exit 1
fi
WANT=$(readlink -f "/nix/var/nix/profiles/system-$PREV-link")            # 期望激活的那一代
if [ -z "$WANT" ]; then
  echo "解析不到 system-$PREV-link 的 store path：无法核对激活结果" >&2
  exit 1
fi
readlink /nix/var/nix/profiles/system    # 仍是 $CUR：test 不动 profile，这是正常的
echo "active=$ACTIVE want=$WANT"
if [ "$ACTIVE" != "$WANT" ]; then
  echo "激活的不是上一代（非当前代际里 id 最大的那一代 system-$PREV-link）：active=$ACTIVE want=$WANT" >&2
  exit 1
fi
```

```bash
sudo nixos-rebuild switch --rollback    # 无异常再落盘，重启后仍是旧代际
```

上面验收块里的 `PREV` 就是这套规则的产物：**非当前代际里 id 最大的那一代**（`grep -vx "$CUR"`
再用 `sort -n | tail -1`），而不是想当然的 `CUR-1`。代际是 `18,22*` 时 `test --rollback` 会去
`system-18-link`，按 `22-1=21` 检查会把一次正确的激活判成失败（21 根本不存在）；反过来，两个
`readlink` 都失败时 `ACTIVE` 与 `WANT` 都是空串，旧写法 `[ "$ACTIVE" != "$WANT" ]` 为假、
打印 `active= want=` 并退出 0，所以这两处现在都先判空再比。

`CUR` 与 `ls -d | sort -V | tail -1` 要指向同一个编号，否则当前不是最高代（上面那段
`test "$CUR" != "$TOP"` 就是这个闸门）。不要用 `ls -l /nix/var/nix/profiles/ | grep -E 'system(-[0-9]+)?-link' | tail -3` 判断：
`system -> …` 这一行排在名称序第一位，`tail -3` 会把它截掉（实测只输出
`system-187-link`、`system-188-link`、`system-189-link`，看不到指向当前代际的链接）。

`--rollback` 不评估 `/etc/nixos`，所以不会被「当前配置」又切回新版。但**两条动作不一定选同一代**：
只有当前代际就是最高代时两者才对得上（都是 N-1）；一旦存在比当前更新的代际，
`test --rollback` 会跳到那一代去。这一点按已装源码实测过（验证脚本 `/home/xy/tmp/akis-pi-review/exp-nix-rollback.py` 用已装 `nix.py` 的原函数，
输出存在同目录的 `exp-nix-rollback.log`（不在仓库里，见该文件头部的复跑命令））：

- `switch|boot --rollback` 走 `nix-env --rollback -p /nix/var/nix/profiles/system`
  （`nix.py:603` 的 `rollback()`），这是 profile 语义下的**上一代**；
- `test|build --rollback` 走 `rollback_temporary_profile`（`nix.py:614`，`services.py:137`）：
  它遍历 `get_generations_from_nix_env` 的**升序**列表（`nix.py:487-490` 按 id 排序），
  把每个非当前代际依次赋给 `previous_gen_id` 且不 break，所以最后选中的是
  **非当前代际里 id 最大的那一代**（`system-<那个 id>-link`），不动 profile。

由此得到两个实际结论（代际列表用固定数据喂给原函数，不依赖 root）：

| 代际布局（* = 当前） | `test --rollback` 选中 | 是不是“上一代” |
|---|---|---|
| 1, 2, 3* | `system-2-link` | 是 |
| 1, 2*, 3, 4 | `system-4-link` | **不是**：跳到了比当前还新的 4 |
| 7*（只有一代） | 报 `could not find previous generation` | — |

所以：**回滚前先确认当前就是最高代际**（上一行 `ls -l` 检查）；若之前已经回滚过、
存在比当前更新的代际，`test --rollback` 会把你送到那一代，而不是 N-1。
这种情况下不要靠 `--rollback`，直接用下面的 `$GEN` 写法显式指定。

**跳到任意一代（不是上一代）**

`--rollback` 没有“回第 N 代”的参数，也不能写成 `--rollback 188`；要指定代际就用那一代对应的链接：

```bash
ls -l /nix/var/nix/profiles/ | grep 'system-[0-9]'   # 代际列表（每行是 system-编号-link → /nix/store/...）
GEN=188         # 示例：本机当前是 189（system -> system-189-link），这里回到 188
# 1. 只试：直接激活那一代自己的 switch-to-configuration，不动 profile（与 test --rollback 同一机制）
sudo "/nix/var/nix/profiles/system-$GEN-link/bin/switch-to-configuration" test
```

`$GEN` 是变量：写成带尖括号的占位符会被 shell 当成输入重定向，命令直接不执行。

第 1 步之后同样是验收点：`pi --version`、`node ~/.pi/agent/scripts/pi-doctor.mjs`、关键服务都正常，
再做第 2 步。把验收插在两段之间，不要整段粘贴：

```bash
# 2. 验收通过后，再把它固定成新的系统代际（新建一代，指向旧系统）
sudo nixos-rebuild switch --store-path "$(readlink -f "/nix/var/nix/profiles/system-$GEN-link")"
```

第 2 步是 `nixos-rebuild-ng` 支持的路径：`switch --store-path X` 会先 `nix-env -p /nix/var/nix/profiles/system --set X` 再激活（`services.py:230` 的 `nix.set_profile` + `nix.py:634` 的 `set_profile`），所以它会成为一代真正的回退点。注意 `--store-path` 与 `--rollback` 互斥（`__init__.py:303` 直接报 `--store-path and --rollback are mutually exclusive`），不要两个一起写。

**不要**先 `nix-env --switch-generation` 再从 `/run/current-system` 执行 `switch-to-configuration`：切换后 profile 已经指向旧代际，而 `/run/current-system` 仍指向正在运行的新系统，那条命令会把新系统再激活一遍。

home-manager 回滚要切换 profile 再跑该代际的 activate（只切链接不会激活）：

```bash
set -euo pipefail              # 切代失败就停止，不能激活仍指向当前代际的 profile
nix-env --list-generations --profile ~/.local/state/nix/profiles/home-manager | tail -5  # 先看编号
GEN=42          # 示例：换成你要回到的 HM 代际编号
nix-env --switch-generation "$GEN" --profile ~/.local/state/nix/profiles/home-manager
~/.local/state/nix/profiles/home-manager/activate
```

**`nh clean` 会吃掉回滚余地**：本机用 `nh clean all` 清代际，默认 `-k 1`（每个 profile 只留 1 代）、`-K 0h`，跑完就只剩当前代际，`--rollback` 与那一代的 `system-编号-link` 同时失效（旧代际的 store path 会被 gc）。要给回滚留余地就用 `nh clean all -k 5 -K 30d`，或在升级验收通过前先不清理。

清理前后都看一眼 `ls -l /nix/var/nix/profiles/ | grep 'system-[0-9]'`：被清掉的代际，那一代的 `system-编号-link` 就不存在了，上面的「跳到任意一代」也没得跳。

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
