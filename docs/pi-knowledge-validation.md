# pi-knowledge 0.12.0 → 0.15.0 + 4 补丁：隔离构建、验收与手工回滚

**当前生产已是 `pi-knowledge@0.15.0` + 4 补丁**（2026-11-22 装上；`~/.pi/agent/settings.json` 的 `packages`
里写的是 `npm:pi-knowledge@0.15.0`）。补丁来源是 `~/tmp/pi-knowledge-probe` 的本地提交
`df4076c1aed1f4916a5a30e88e7cda3c182cf521`（分支 `patched-0.15.0`，也在
`~/tmp/pi-knowledge-patched-head`）——**补丁不在上游仓库里**，跟上游时必须先切回这个提交再重建。
下面第 1–5 节保留的是升级前的隔离验证流程（可重跑），第 6 节是回滚；本次安装与回滚的准确命令见
「当前安装状态」一节。

**待固化项**：补丁树目前只存在于 `~/tmp`（`scripts/backup-restic.sh` 同时排除 `tmp` 与 `npm/`），
所以「现在装对了」不等于「能重装」。把基线 + 四个补丁 + 构建身份放进受版本管理的位置还没做，
在此之前不要把 `~/tmp/pi-knowledge-probe` 当成可丢的临时目录。

**本文件不含任何自动闸门脚本，关键判断由操作者完成。** 这里只有「跑哪条命令、看什么输出、不符合就回滚」。
原先那套集中式备份/回滚脚本已在 2026-11-22 删除（理由见 `CHANGELOG.md` 那条），本文件随之改回
由操作者核对。

## 当前安装状态（2026-11-22）

装了 **0.15.0 + 4 补丁**，方式分两步：

```bash
set -euo pipefail
cd "$HOME/.pi/agent"
# 1) 先把上游 0.15.0 装成 npm 包（这步会重写 settings.json 里的包版本条目）
pi install npm:pi-knowledge@0.15.0
# 2) 再把补丁产物盖到已装包上（只盖产物，不整目录覆盖 node_modules）
cp -a "$HOME/tmp/pi-knowledge-probe/dist/." "$HOME/.pi/agent/npm/node_modules/pi-knowledge/dist/"
cp -a "$HOME/tmp/pi-knowledge-probe/src" "$HOME/.pi/agent/npm/node_modules/pi-knowledge/src"
```

`package.json` 只同步补丁改过的那一个字段：把 `tree-sitter-qmljs`（`0.3.1`）从 `dependencies`
移到 `optionalDependencies`（QML 在装不上的主机上降级为文本分块，不阻断其他语言）。
覆盖面用 `diff -r --brief ~/tmp/pi-knowledge-probe/dist \
"$HOME/.pi/agent/npm/node_modules/pi-knowledge/dist"` 核对：无输出，说明产物与补丁构建一致；
`src/` 同样无输出。

本次验收输出：`node -e "import('file:///home/xy/.pi/agent/npm/node_modules/pi-knowledge/dist/index.js')
.then(m=>console.log('loaded',typeof m.default))"` → `loaded function`；`node scripts/pi-doctor.mjs` →
0 FAIL（PASS/WARN 计数取 `node scripts/pi-doc-numbers.mjs` 的输出，不写死在文档里）；
`node scripts/pi-doc-numbers.mjs` → 每个测试文件全绿、无失败项；`package.json` 的 `version` → `0.15.0`。

回滚（两步都要做，顺序不能省）：

```bash
set -euo pipefail
# 1) 包版本回 0.12.0（会重写 settings.json 的条目）
pi install npm:pi-knowledge@0.12.0
# 2) 用升级前的整包备份盖回去（补丁产物与 package.json 改动一并消失）
B="$HOME/tmp/pi-knowledge-0.12.0.bak-202611221831"
test -d "$B" || { echo '备份目录不在，先确认备份名' >&2; exit 1; }
cp -a "$B/." "$HOME/.pi/agent/npm/node_modules/pi-knowledge/"
# 3) 知识库若已被 0.15.0 迁移过，再用升级前的库备份还原（先退出所有 Pi）
#    cp -a "$HOME/tmp/knowledge-db.bak-202611221831/." "$HOME/.pi/knowledge/"
node -p "require('$HOME/.pi/agent/npm/node_modules/pi-knowledge/package.json').version"
```

最后一条应当打印 `0.12.0`；`settings.json` 若还写着 `0.15.0` 就以 `git diff settings.json` 核对。

## 本机事实（三条，别照抄评审笔记）

1. **存储位置**是 `~/.pi/knowledge/`（`knowledge.db` + `vectors/` + `models/`），不是
   `~/.pi/agent/knowledge-storage`。备份与回滚针对的就是这个目录。
2. **没有 CLI**：0.12.0 的 `package.json` 没有 `bin`，`dist` 里也没有 `cli.js`，所以不存在
   `node dist/cli.js index ...` 这类命令。索引与检索只能经 Pi 的工具
   （`knowledge_add`/`knowledge_update`/`knowledge_search`/`knowledge_status`/`knowledge_doctor`/`knowledge_remove`）。
3. **隔离方式**是 `PI_KNOWLEDGE_DIR` 指向别处；`PI_KNOWLEDGE_NODE_PATH` 只在本地嵌入走隔离 worker 且宿主不是
   Node 时才需要。日常整机备份 `scripts/backup-restic.sh` **不包含** `~/.pi/knowledge`，所以升级前必须单独备份。

## 为什么要升（唯一的理由）

0.12.0 给 Markdown 分块时把同一文件的多个段落算成同一行号。同一份输入在两个版本上的实测
（评审仓库 `/home/xy/tmp/akis-pi-review/exp-pi-knowledge-spans.json`）：

| 版本 | 第 4 行的段落 | 第 6 行的段落 |
|---|---|---|
| 0.12.0（升级前） | `start_line: 7` ✗ | `start_line: 7` ✗ |
| 0.15.0 + 4 补丁 | `start_line: 4` ✓ | `start_line: 6` ✓ |

行号错了会直接影响「按引用回去读原文」的可靠性。除它之外的升级收益（并发锁、短读 fail-closed 等）
在本机都没有复现过，不算理由。

## 1. 在 ~/tmp 隔离构建 0.15.0 + 4 补丁

不要在 `~/.pi/agent/npm` 或 `~/.pi/agent/vendor` 里原地构建。

```bash
set -euo pipefail
cd "$HOME/tmp/pi-knowledge-probe"
git describe --tags --always
git log --oneline -1
git status --porcelain
git diff --stat v0.15.0..HEAD | tail -2
```

补丁已经固化成一次本地提交（`df4076c…`，分支 `patched-0.15.0`），所以工作树应当是干净的
（`git status --porcelain` 无输出，`git describe` 不带 `-dirty`）。补丁本身看相对上游的差异：
`git diff --stat v0.15.0..HEAD` 应当是 **14 个文件**——**10 个改动文件**，外加 4 个新增文件
（`src/storage/kb-lock.ts`、`src/types/` 与两个测试），这就是 4 个补丁（搜索与更新尾延迟优化、
markdown chunk 真实 source span 行号对齐、边界复核修复、QML 可选依赖）。差异为空说明补丁丢了，
先别往下走。

工作树不存在时，先 `git clone https://github.com/nczz/pi-knowledge.git ~/tmp/pi-knowledge-probe`、
`git checkout v0.15.0`，再按评审材料把那 4 个补丁重新应用一遍——**补丁不在上游仓库里，也不在本仓库里**，
本文件不提供替身脚本来重建它。

把补丁固化成一次本地提交并记下身份（后面回滚就靠这个提交）：

```bash
set -euo pipefail
cd "$HOME/tmp/pi-knowledge-probe"
git switch -c patched-0.15.0
git add -A
git -c user.name=xy -c user.email=xy@localhost commit -m 'pi-knowledge 0.15.0 + 4 补丁'
git rev-parse HEAD | tee "$HOME/tmp/pi-knowledge-patched-head"
```

分支已存在时 `git switch -c` 会失败，改成 `git switch patched-0.15.0` 再 `git rev-parse HEAD`。
**这个 HEAD 是补丁版的唯一身份**：以后跟上游时必须先切回它再重建，否则「升级」等于「丢补丁」。

构建并记录耗时：

```bash
set -euo pipefail
cd "$HOME/tmp/pi-knowledge-probe"
ONNXRUNTIME_NODE_INSTALL=skip npm ci
{ time ONNXRUNTIME_NODE_INSTALL=skip npm run build ; } 2>&1 | tee "$HOME/tmp/pi-knowledge-build-$(date +%Y%m%d).log"
```

验收判据：`npm run build` 退出 0；日志里 `time` 的 `real` 就是本次构建耗时，记进下面的对照表；
`dist/index.js` 的修改时间晚于构建开始时间。`ONNXRUNTIME_NODE_INSTALL=skip` 是 CPU 路径，不要在构建时
下载 CUDA 运行时。

## 2. 建隔离库并采集对照数据

```bash
set -euo pipefail
mkdir -p "$HOME/tmp"
PROBE=$(mktemp -d "$HOME/tmp/kb-probe-XXXXXX")
PI_KNOWLEDGE_DIR=$(realpath -m -- "$PROBE/knowledge")
export PI_KNOWLEDGE_DIR
mkdir -p "$PI_KNOWLEDGE_DIR" "$HOME/tmp/kb-probe-src"
printf '%s\n' "$PI_KNOWLEDGE_DIR" > "$HOME/tmp/kb-probe-dir"
echo "隔离库：$PI_KNOWLEDGE_DIR（生产库是 ~/.pi/knowledge，不要指过去）"
```

锚点输入（第 4 行和第 6 行各一段，和上表同一形状）：

```bash
set -euo pipefail
mkdir -p "$HOME/tmp/kb-probe-src"
cat > "$HOME/tmp/kb-probe-src/anchor.md" <<'MD'
# 锚点输入
（第 2 行是填充）
（第 3 行是填充）
第 4 行的段落：alpha marker
（第 5 行是填充）
第 6 行的段落：beta marker
MD
cat -n "$HOME/tmp/kb-probe-src/anchor.md"
```

`cat -n` 的输出就是判据的真值：`alpha marker` 在第 4 行，`beta marker` 在第 6 行。

采集（顺序固定，两遍用同一份输入）：

1. 启动 Pi 时带上 `PI_KNOWLEDGE_DIR`（指向上面那个隔离库），用 `knowledge_add` 建库并加入
   `~/tmp/kb-probe-src/anchor.md`；
2. `knowledge_search` 查 `alpha marker` 与 `beta marker`，记下返回 chunk 的 `start_line`；
3. `knowledge_status` 记下 schema 版本、库名、chunk 数；
4. 用同一份语料跑 20 次 `knowledge_search`（同一查询、同一 `limit`），把每次耗时按秒记下来，
   排序后取第 19 次的值作为 p95；
5. 换 0.12.0（见下节）把 1–4 再做一遍，填进同一张表。

查询延迟还可以用仓库自带基准做一次交叉核对（同一台机器、同一份语料，只换构建产物）：

```bash
set -euo pipefail
cd "$HOME/tmp/pi-knowledge-probe"
npm run bench 2>&1 | tee "$HOME/tmp/pi-knowledge-bench-$(date +%Y%m%d).log"
grep -E 'search|hz|p75|p99' "$HOME/tmp/pi-knowledge-bench-$(date +%Y%m%d).log"
```

vitest 的 bench 输出 `mean`/`p75`/`p99`/`p995`（没有 p95），所以 p95 以上面第 4 步的 20 次实测为准，
bench 只用来确认「同一输入下没有数量级变化」。

## 3. 对照表（人工填写，不符合就不升级）

| 项目 | 0.12.0 | 0.15.0 + 4 补丁 | 判据 |
|---|---|---|---|
| `npm run build` 的 real 耗时 | 不适用（用已发布包） | 记录实测秒数 | 与上一次构建同一数量级；明显变慢要查补丁 |
| `alpha marker` 的 `start_line` | 7（已知缺陷） | 必须 4 | 两段行号不同且等于真实行号 |
| `beta marker` 的 `start_line` | 7（已知缺陷） | 必须 6 | 同上 |
| 20 次检索的 p95 | 记录秒数 | 记录秒数 | 不显著劣于 0.12.0（例如 ≤1.3×） |
| `knowledge_status` 的 schema 版本 | 记录 | 记录 | 变化时先确认迁移会向前兼容 |
| 同一查询的结果条数/首条文件名 | 记录 | 记录 | 不能少条、不能换文件 |

第 2、3 行任一不对就不升级：这是升级的唯一理由。p95 变差不能接受时才回退构建，schema 变化要先读 CHANGELOG。

## 4. 升级前：生产库快照

先退出所有 Pi 进程（索引进程持有 SQLite），再备份。备份只认本次 `backup --json` 自己的
`summary.snapshot_id`：`restic` 的 `3` 表示源文件读取不全、`11` 表示仓库已锁定，两者都会留下或沿用不完整的
快照，不能当回滚点。

```bash
set -euo pipefail
REPO=/run/media/xy/shandisk/restic-nixos
if ! bash "$HOME/.pi/agent/scripts/backup-restic.sh" --ready; then echo '备份盘不可用' >&2; exit 1; fi
if pgrep -x pi > /dev/null; then echo '还有 Pi 在跑，先退出' >&2; exit 1; fi
SUMMARY=$(restic -r "$REPO" backup "$HOME/.pi/knowledge" "$HOME/.pi/agent/settings.json" \
  --tag pre-knowledge-upgrade --json) || { echo "restic backup 失败，退出码 $?" >&2; exit 1; }
SNAP=$(printf '%s\n' "$SUMMARY" | sed -n 's/.*"snapshot_id":"\([0-9a-f]\{64\}\)".*/\1/p')
: "${SNAP:?summary 里没有 snapshot_id，这次备份不能当回滚点}"
printf '%s\n' "$SNAP" > "$HOME/tmp/pi-knowledge-snapshot-id"
echo "本次快照 $SNAP（已写入 ~/tmp/pi-knowledge-snapshot-id）"
restic -r "$REPO" ls "$SNAP" --json | grep -E 'knowledge\.db|/vectors/|settings\.json'
```

要看到三类成员都在：`knowledge.db`、`vectors/` 下的向量文件、`settings.json`。`grep` 没有输出就重做备份。
标签写死 `pre-knowledge-upgrade`，不要带日期（`--tag` 是精确匹配）。

## 5. 切到新版本

1. 退出所有 Pi 会话；
2. 把 `settings.json` 里的 `npm:pi-knowledge@0.12.0` 换成新版本条目（用隔离构建产物就是本地包装入的那一条），
   一次只改这一行，重启 Pi；
3. 在 Pi 里 `knowledge_status` 看 schema 版本与库大小；
4. 对 3 个真实项目各跑一次 `knowledge_search`，与第 2 节记下的已知答案（文件名 + 行号）逐条对照；
5. 跑 `node scripts/pi-doctor.mjs`，期望 `packages installed` PASS、无 FAIL。

第 4 步是这次升级的验收核心：升级前记的期望值就是判据，不是「看着差不多」。

升级通过后再拍一张快照，与升级前那张成对保留（以后排查「哪个版本写的库」就看这两张）：

```bash
set -euo pipefail
REPO=/run/media/xy/shandisk/restic-nixos
cd "$HOME/.pi/agent"
if ! bash scripts/backup-restic.sh --ready; then echo '备份盘不可用' >&2; exit 1; fi
if pgrep -x pi > /dev/null; then echo '还有 Pi 在跑，先退出' >&2; exit 1; fi
SUMMARY=$(restic -r "$REPO" backup "$HOME/.pi/knowledge" "$HOME/.pi/agent/settings.json" \
  --tag post-knowledge-upgrade --json) || { echo "restic backup 失败，退出码 $?" >&2; exit 1; }
POST=$(printf '%s\n' "$SUMMARY" | sed -n 's/.*"snapshot_id":"\([0-9a-f]\{64\}\)".*/\1/p')
: "${POST:?summary 里没有 snapshot_id}"
printf '%s\n' "$POST" > "$HOME/tmp/pi-knowledge-post-snapshot-id"
echo "升级后快照 $POST（升级前在同目录 pi-knowledge-snapshot-id）"
restic -r "$REPO" diff "$(cat "$HOME/tmp/pi-knowledge-snapshot-id")" "$POST"
```

`restic diff` 的输出应当是「库文件有变化、配置只改了 `packages` 那一行、向量文件成套增加/不变」这三类，
出现 `-` 删除的向量文件就要查清楚原因再下线旧库。

## 6. 回滚（手工流程）

顺序固定：**退出 Pi → 列成员 → 还原到新目录 → 人工核对 → 才切换**。

代码侧回滚（当前这次）：先退出 Pi，把 `settings.json` 的 `packages` 条目改回旧版本行（当前是
`npm:pi-knowledge@0.15.0`），**再**用升级前的整包备份盖回已装包（补丁产物与 `package.json` 改动一并消失，
具体命令见「当前安装状态」一节）；只改版本行会留下「旧版本的包 + 补丁产物」这种混合状态。
重启 Pi 后用 `node -p "require('$HOME/.pi/agent/npm/node_modules/pi-knowledge/package.json').version"` 核对。
补丁侧回滚（以后跟上游时）：`cd "$HOME/tmp/pi-knowledge-probe"` 后
`git checkout "$(cat "$HOME/tmp/pi-knowledge-patched-head")"`，再
`ONNXRUNTIME_NODE_INSTALL=skip npm ci && ONNXRUNTIME_NODE_INSTALL=skip npm run build`；
只 `git checkout v0.15.0` 会丢掉 4 个补丁。

数据侧回滚：

```bash
set -euo pipefail
REPO=/run/media/xy/shandisk/restic-nixos
SNAP=$(cat "$HOME/tmp/pi-knowledge-snapshot-id")
: "${SNAP:?先把升级前那次备份公布的 ID 写进 ~/tmp/pi-knowledge-snapshot-id}"
if pgrep -x pi > /dev/null; then echo '还有 Pi 在跑，先退出再还原' >&2; exit 1; fi
restic -r "$REPO" snapshots "$SNAP" --json
restic -r "$REPO" ls "$SNAP" --json | grep -E 'knowledge\.db|/vectors/|settings\.json'
RESTORE="$HOME/tmp/restore-$(date +%s)"
mkdir -p "$RESTORE"
restic -r "$REPO" restore "$SNAP" --target "$RESTORE"
printf '%s\n' "$RESTORE" > "$HOME/tmp/pi-knowledge-restore-dir"
echo "已还原到 $RESTORE（人工核对完再切换）"
```

人工核对（逐条看输出）：

```bash
set -euo pipefail
RESTORE=$(cat "$HOME/tmp/pi-knowledge-restore-dir")
: "${RESTORE:?先完成上一步的还原}"
find "$RESTORE$HOME/.pi/knowledge" -maxdepth 2 -type f -printf '%s %p\n'
find "$RESTORE$HOME/.pi/knowledge/vectors" -maxdepth 1 -type f | wc -l
stat -c '%A %U:%G %s %n' "$RESTORE$HOME/.pi/knowledge/knowledge.db" "$HOME/.pi/knowledge/knowledge.db"
sha256sum "$RESTORE$HOME/.pi/agent/settings.json" "$HOME/.pi/agent/settings.json"
diff -u "$RESTORE$HOME/.pi/agent/settings.json" "$HOME/.pi/agent/settings.json" || true
```

核对通过后再切换（旧目录改名留底）：

```bash
set -euo pipefail
RESTORE=$(cat "$HOME/tmp/pi-knowledge-restore-dir")
: "${RESTORE:?先完成还原与人工核对}"
if pgrep -x pi > /dev/null; then echo '还有 Pi 在跑，先退出再切换' >&2; exit 1; fi
STAMP=$(date +%Y%m%d%H%M%S)
mv "$HOME/.pi/knowledge" "$HOME/.pi/knowledge.pre-restore-$STAMP"
mv "$RESTORE$HOME/.pi/knowledge" "$HOME/.pi/knowledge"
cp -p "$RESTORE$HOME/.pi/agent/settings.json" "$HOME/.pi/agent/settings.json"
echo "旧库留在 ~/.pi/knowledge.pre-restore-$STAMP，验收通过后再删"
```

切换后启动 Pi，用 `knowledge_status` 与 `knowledge_search` 确认旧库能读；不通过就把
`.pre-restore-$STAMP` 改回来。**停不下来的顺序问题**：还原和切换都要求 Pi 已退出，先退出再动目录；
WAL 模式下的数据库在进程还活着时被搬走，下一个会话读到的就是混合状态。

## 7. 已知限制（人工检查清单）

这些是**人工检查项**，不是自动保证；没有脚本替你判断，也没有「校验通过」这四个字可以引用。

1. **向量文件必须成套出现**：`ls "$HOME/.pi/knowledge/vectors" | wc -l` 的数量与升级前记录一致，
   每个文件大小不为 0。少一个就说明库和向量不同步，先回滚，不要「先跑起来看看」。
2. **`settings.json` 需与库版本匹配**：`grep -n 'pi-knowledge@' "$HOME/.pi/agent/settings.json"` 的版本
   必须与 `node -p "require('$HOME/.pi/agent/npm/node_modules/pi-knowledge/package.json').version"` 一致，
   也与 `knowledge_status` 报的版本一致。三者不一致时以库为准回滚。
3. **遗留 WAL/SHM 会让判断失真**：切换前 `ls -l "$HOME/.pi/knowledge"` 看有没有 `knowledge.db-wal` /
   `knowledge.db-shm`；有就说明有进程还在写，退出 Pi 后它们仍在就人工确认没有 Pi 进程再继续。
4. **没有隔离就没有回滚**：任何验证都只在 `PI_KNOWLEDGE_DIR` 指向 `~/tmp/kb-probe-*` 时做；
   生产库是 `~/.pi/knowledge`，指过去就是毁数据。
5. **升级收益只有锚点行号这一条**在同一台机器上复现过；其余收益（并发锁、短读降级）只作为回归观察记录，
   不作为升级理由，也不要写进「已验证」。
6. 本机没有 `sqlite3` CLI：库层面的检查用 Pi 的 `knowledge_doctor`，文件层面用 `sha256sum`、`stat`、`find`，
   不要假设 `sqlite3` 可用。
