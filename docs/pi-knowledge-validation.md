# pi-knowledge 升级验证清单（草案，未执行）

本文件只写验证项与闸门，**不升级、不改生产配置**。当前生产：`pi-knowledge@0.12.0`
（`settings.json` 的 `packages`）。评审仓库里另有 0.15.0 + 4 个补丁的试验分支，
但本机无法离线核实该版本与补丁内容，所以先把"怎么验"写死，再谈换版本。

## 与评审笔记不一致的三处（以本机实测为准）

1. **存储位置**：不是 `~/.pi/agent/knowledge-storage`，而是 `~/.pi/knowledge/`
   （`knowledge.db` + `vectors/` + `models/`，README「Data Storage」；本机实测存在）。
   备份/回滚针对的是这个目录。
2. **没有 CLI**：0.12.0 的 `package.json` 没有 `bin`，`dist` 里也没有 `cli.js`，
   所以不存在 `node dist/cli.js index ...` 这类命令。索引与检索**只能**经 Pi 的工具
   （`knowledge_add`/`knowledge_update`/`knowledge_search`/`knowledge_status`/
   `knowledge_doctor`/`knowledge_remove`）或直接调库。
3. **隔离方式**：用 `PI_KNOWLEDGE_DIR` 把知识库指到别处（README 的 env 表），
   `PI_KNOWLEDGE_NODE_PATH` 只在本地嵌入走隔离 worker 且宿主不是 Node 时才需要。

## 已核实的缺陷（升级的唯一理由）

0.12.0 给 Markdown 分块时把同一文件的多个段落算成同一行号。评审仓库的实测数据
（`/home/xy/tmp/akis-pi-review/exp-pi-knowledge-spans.json`，同一输入）：

| 版本 | 第 4 行的段落 | 第 6 行的段落 |
|---|---|---|
| 0.12.0（本机装的是这个） | `start_line: 7` ✗ | `start_line: 7` ✗ |
| 打过补丁的分支 | `start_line: 4` ✓ | `start_line: 6` ✓ |

行号错了会直接影响"按引用回去读原文"的可靠性，这是值得升级的点；除它之外的
升级收益（并发锁、短读 fail-closed 等）在本机都没有复现过，不算理由。

## 验证环境

```bash
export PI_KNOWLEDGE_DIR=/tmp/kb-probe-$(date +%s)/knowledge   # 隔离库，不碰生产
# 立刻规范化：展开 `..` 与符号链接。后面所有块都基于这个绝对值，路径花样（
# `../..`）不会再把写/截断带到隔离库外面去。
PI_KNOWLEDGE_DIR=$(realpath -m -- "$PI_KNOWLEDGE_DIR")
export PI_KNOWLEDGE_DIR
mkdir -p "$(dirname "$PI_KNOWLEDGE_DIR")" /tmp/kb-probe-src
```

前置：

0. 仓库变量：下面的 restic 命令都显式带 `-r`。交互 shell 里没有 `RESTIC_REPOSITORY`
   （那是 `scripts/backup-restic.sh` 内部自己设的），省略 `-r` 只会得到
   `Fatal: Please specify repository location (-r or --repository-file)`（restic 0.18.1 实测，
   与 `docs/pi-upgrade.md` 的 Restic 快照节一致）：

   ```bash
   REPO=/run/media/xy/shandisk/restic-nixos
   ```

1. 生产库快照：`restic -r "$REPO" backup ~/.pi/knowledge --tag pre-knowledge-upgrade`。
   **注意**：`scripts/backup-restic.sh` 只包含 `~/.pi/agent`（且排除 npm/vendor/tmp），
   不含 `~/.pi/knowledge`，所以不能指望日常备份把它带上。
   备份完用下面的查询确认真的落了盘（`--tag` 是精确匹配，不要给标签拼日期）：

   ```bash
   # 不靠 `--latest 1`：它按 host+paths 分组（`snapshots --help`：`--latest n  only show the
   # last n snapshots for each host and path`）。只写 `--latest 1` 会把别的路径的最新快照也
   # 列出来；只加 `--path ~/.pi/knowledge` 也不行——后面「升级步骤」还会把知识库与
   # settings.json 一起备一次，那是另一个路径对，同标签下就是第二组（实测 2 条）。
   # time 是带时区的 RFC3339，必须按**时刻**排，不按字符串：`18:30+09:00`（= 09:30Z）
   # 字符串上排在 `13:40Z` 后面，实际却早 4 小时 10 分，按字符串会拿到更旧的那条。
   restic -r "$REPO" snapshots --tag pre-knowledge-upgrade --json | python3 -c '
import json, sys
from datetime import datetime, timezone

def at(row):
    return datetime.fromisoformat(row["time"].replace("Z", "+00:00")).astimezone(timezone.utc)

want = ["/home/xy/.pi/knowledge"]
rows = [row for row in json.load(sys.stdin) if sorted(row["paths"]) == want]
rows.sort(key=at)
assert rows, "no snapshot with exactly " + str(want)
print(rows[-1]["short_id"], rows[-1]["time"])'
   ```

   看到一条 ID 与时间才说明这次的 `~/.pi/knowledge` 被备份了。
2. Node 版本与 `better-sqlite3` 原生绑定兼容（本机 Node v24.21.0；0.12.0 自带
   `node_modules/better-sqlite3`，新版本要重新编译或换预编译包）
3. 采样一份"已知答案"的语料：取 3 个真实项目的 README/代码各一份，记录期望命中的
   文件名 + 行号，作为下面的对照表

## 必须验证的 6 项

分级：**1、3、5、6 项任一失败就不升级**；**2、4 项失败只记已知缺陷**（下面「闸门」一节以此为准）。

### 1. Markdown 锚点行号

把上表那两段输入写进 `/tmp/kb-probe-src/anchor.md`（第 4 行与第 6 行各一段），
`knowledge_add` 建库 → `knowledge_search` 查两段的特征词 → 看返回 chunk 的
`start_line`：

- 判据：两段的行号必须**不同**，且等于文件里的真实行号
- 0.12.0 的已知结果：都是 7（失败）

### 2. 并发索引的锁保护

两个 Pi 进程对同一个 `PI_KNOWLEDGE_DIR` 同时 `knowledge_update`：

- 判据：不出现 SQLite `database is locked` 崩溃；`knowledge_status` 里只有一个
  `indexing`，另一个等待或报"已有索引进行中"
- 注意：0.12.0 的 `locks.db` 在评审笔记里提过，本机**没有**这个文件，
  以新版本的实际表结构为准，不要照抄笔记里的表名

### 3. 短读 / 向量错配必须 fail-closed

1. 建一个正常 KB，确认能搜到
2. 把 `vectors/` 里对应的向量文件截断一半（`truncate` 不接受百分比：
   `truncate -s 50% "$VEC"` 会报 `truncate: 无效的数字: ‘50%’` 并退出 1；
   `truncate -s 50% <file>` 这种尖括号写法连 `bash -n` 都过不了，尖括号是输入重定向）
   只截断**隔离库**里的向量：生产库是 `~/.pi/knowledge/vectors/`，指向那里就是毁数据：

   ```bash
   # 必须指向上面「验证环境」里的隔离库，不碰生产 ~/.pi/knowledge/vectors/
   : "${PI_KNOWLEDGE_DIR:?先执行「验证环境」里的 export PI_KNOWLEDGE_DIR=...}"
   # 先规范化再判：`/tmp/kb-probe-x/../../home/xy/.pi/knowledge` 的前缀是 `/tmp/kb-probe-*`，
   # 只做字符串 `case` 会放行，解析后却是生产库（记录桩实测：这一支会拿生产向量文件调
   # `truncate`）。`realpath -m` 展开 `..` 与符号链接，库还不存在时也能解析。
   KB=$(realpath -m -- "$PI_KNOWLEDGE_DIR")
   PROD=$(realpath -m -- "$HOME/.pi/knowledge")
   case "$KB" in
     /tmp/kb-probe-*) ;;
     *) echo "refusing: $KB 不是隔离验证库（必须在 /tmp/kb-probe-* 下）" >&2; exit 1 ;;
   esac
   case "$KB" in
     "$PROD"|"$PROD"/*) echo "refusing: $KB 解析后落在生产库 $PROD" >&2; exit 1 ;;
   esac
   PI_KNOWLEDGE_DIR=$KB
   VEC=$(ls "$PI_KNOWLEDGE_DIR"/vectors/*.bin 2>/dev/null | head -1)   # 换成实际向量文件
   # 先确认文件存在再 stat：旧写法直接 `stat` 一个不存在的路径，得到空值后算术展开报“/ 2”错误
   if [ -z "$VEC" ] || [ ! -f "$VEC" ]; then
     echo "no vector file under $PI_KNOWLEDGE_DIR/vectors/；先建好隔离库再试" >&2
     exit 1
   fi
   truncate -s $(( $(stat -c %s "$VEC") / 2 )) "$VEC" && stat -c %s "$VEC"
   ```

3. 再搜

- 判据：搜索**不崩溃**、不返回错配向量，日志有明确 warning（0.12.0 有
  "embedding signature 不兼容就跳过向量检索并告警"的机制，见 README；这条是回归确认）

### 4. 缺 QML 解析器时降级

0.12.0 的 `dist/src/indexer/chunkers/code-ast.js:79` 是 `await import("tree-sitter-qmljs")`
动态加载，缺失应当降级而不是崩。验证：

1. 在一个**临时副本**的 pi-knowledge 目录里删掉 `tree-sitter-qmljs`
2. 索引一个 `.qml` 文件
3. 判据：索引完成，无 crash，`knowledge_status` 记为跳过或按文本分块处理

### 5. 旧库可读性（最重要）

用 0.12.0 建库 → 用新版本读同一个 `PI_KNOWLEDGE_DIR`：

- 判据：能读则直接可用；不能读必须给出明确迁移指令（`knowledge_doctor` 的 action），
  不允许静默返回空结果
- 顺带确认 README 说的"schema 迁移自动执行，但索引期行为变化不会回填到既有向量"
  是否仍然成立

### 6. 回滚快照可用

1. 从 restic 还原 `~/.pi/knowledge` 到一个**新目录**（`mktemp -d`，不要复用固定路径）
2. 用 0.12.0 指向它搜索已知关键词

- 判据：旧版本能正常读还原出来的库（否则"能升级"就等于"不能回滚"）

## 升级步骤（闸门通过之后）

1. 退出所有 Pi 会话（索引进程持有 SQLite）
2. 快照：`restic -r "$REPO" backup ~/.pi/knowledge ~/.pi/agent/settings.json --tag pre-knowledge-upgrade`
   （这一对路径就是上面选 ID 里的 `want`；再单独备一次知识库会多出第二组，所以回滚块按
   路径集合完全相等来筛，而不是按 `--latest 1`）
3. 隔离构建新版本（`ONNXRUNTIME_NODE_INSTALL=skip npm ci && npm run build`，不要在
   `~/.pi/agent/npm` 里原地构建）
4. 先只改 `PI_KNOWLEDGE_DIR` 指向的隔离库做一次全流程（add/update/search/status/doctor）
5. 改 `settings.json` 的 `packages` 版本 → 启动 Pi → `knowledge_status` 看 schema 版本
6. 对 3 个真实项目各跑一次 `knowledge_search`，与步骤 0 的对照表比对文件名与行号

## 回滚

```bash
cd ~/.pi/agent
set -euo pipefail        # 任何一步失败就停：下面的替换不会在“半成品”上执行
REPO=/run/media/xy/shandisk/restic-nixos
# 1. 选 ID：按标签筛出候选，再要求路径集合**完全等于这次备份的那一对**（知识库 + settings.json），
#    取 time 最新的一条。不靠 `--latest 1`：它按 host+paths 分组，先单独备一次知识库、
#    再备知识库+settings.json，同标签下就是两组（实测 2 条）。
#    也不加 `--group-by`：0.18.1 带它时 `--json` 输出的是 [{group_key, snapshots:[…]}]。
#    time 是带时区的 RFC3339，按**时刻**排序，不按字符串：`17:00:00+09:00`（= 08:00Z）字符串上排在
#    `16:00:00Z` 后面，实际却早了 8 小时，按字符串会选中更旧的数据。
SNAP=$(restic -r "$REPO" snapshots --tag pre-knowledge-upgrade --json | python3 -c '
import json, sys
from datetime import datetime, timezone

def at(row):
    return datetime.fromisoformat(row["time"].replace("Z", "+00:00")).astimezone(timezone.utc)

want = sorted(["/home/xy/.pi/knowledge", "/home/xy/.pi/agent/settings.json"])
rows = [row for row in json.load(sys.stdin) if sorted(row["paths"]) == want]
rows.sort(key=at)
assert rows, "no snapshot with exactly " + str(want)
print(rows[-1]["short_id"])')
echo "$SNAP"
# 2. 复核这条快照自己的标签与路径（不根据分组名猜；查单条是 `snapshots ID`）
restic -r "$REPO" snapshots "$SNAP" | grep -F 'pre-knowledge-upgrade'
restic -r "$REPO" snapshots "$SNAP" | grep -F '/home/xy/.pi/knowledge'
# 3. 还原到**一个全新的空目录**：restic restore 不删除目标里快照没有的文件，
#    复用 /tmp/restore 时上一次的 knowledge.db 会留着，下面第 4 步的 test -s 就被旧文件骗过。
TMPROOT=$(mktemp -d)
restic -r "$REPO" restore "$SNAP" --target "$TMPROOT"
restored="$TMPROOT/home/xy/.pi/knowledge"
restored_settings="$TMPROOT/home/xy/.pi/agent/settings.json"
# 4. 所有闸门都在**动生产目录之前**跑：目录存在、库能被 SQLite 真正打开且有表、settings.json
#    存在且 packages 里确实钉着 0.12.0。旧写法只查 16 字节头 + 512 字节，一个 512 字节的伪库
#    （头正确、内容是垃圾）能过闸门，SQLite 打开时才报 file is not a database；settings.json
#    用的是字符串 grep，`note` 字段里恰好写着这个版本号、或者实际是 0.12.0-beta.1 都能过。
test -d "$restored"
test -s "$restored/knowledge.db"
test "$(stat -c %s "$restored/knowledge.db")" -ge 512
python3 - "$restored/knowledge.db" <<'PY'
# `mode=ro&immutable=1`：只读地真打开一次，不建 -shm/-wal（备份前已退出 Pi，快照里没有 WAL）。
# 伪库在这里就会报错：头对、内容不对的文件得到 `file is not a database` 或 `database disk image is malformed`。
import sqlite3, sys
try:
    con = sqlite3.connect("file:" + sys.argv[1] + "?mode=ro&immutable=1", uri=True)
    tables = [row[0] for row in con.execute("select name from sqlite_master where type = 'table'")]
    verdict = con.execute("pragma quick_check").fetchone()[0]
except sqlite3.DatabaseError as error:
    sys.exit("回滚中止：%s 不是可用的 SQLite 库（%s）" % (sys.argv[1], error))
if verdict != "ok":
    sys.exit("回滚中止：%s 的 quick_check 是 %r" % (sys.argv[1], verdict))
if not tables:
    sys.exit("回滚中止：%s 里没有任何表（空库不能当回滚点）" % sys.argv[1])
print("knowledge.db 可用，表：" + ", ".join(tables))
PY
test -s "$restored_settings"
python3 - "$restored_settings" <<'PY'
import json, sys
want = "npm:pi-knowledge@0.12.0"
try:
    data = json.load(open(sys.argv[1], encoding="utf-8"))
except ValueError as error:
    sys.exit("回滚中止：%s 不是合法 JSON（%s）" % (sys.argv[1], error))
packages = data.get("packages") if isinstance(data, dict) else None
if not isinstance(packages, list) or want not in packages:
    sys.exit("回滚中止：%s 的 packages 里没有 %s（实际是 %r）" % (sys.argv[1], want, packages))
print("settings.json 的 packages 钉着 " + want)
PY
# 5. 旧库先挪到一个**本次新建**的备份名：固定的 .pre-restore 若已存在，mv 会按目录语义
#    把旧库塞到它里面（实测 .pre-restore/knowledge/knowledge.db），回滚点就不是你以为的那个路径。
#    第二步失败时把旧库搬回去，不留“库已经不在了”的中间态。
OLD=~/.pi/knowledge.pre-restore.$(date +%Y%m%dT%H%M%S)
test ! -e "$OLD"
mv ~/.pi/knowledge "$OLD"
if ! mv "$restored" ~/.pi/knowledge; then mv "$OLD" ~/.pi/knowledge; exit 1; fi
# 6. settings.json 也从**同一条快照**里恢复（上面第 4 步已经验过它确实是 0.12.0），不用 git：升级版本可能已经提交或暂存，
#    `git checkout -- settings.json` 会成功退出却把升级版留在工作树里。
#    这一步失败就把库换回去：否则库已换、配置还是升级版（记录桩实测：旧写法 `cp -a` 返回 1 后
#    库已经换过两次路径、脚本退出 1，旧库没有搬回）。
if ! cp -a "$restored_settings" ~/.pi/agent/settings.json; then
  FAILED=~/.pi/knowledge.failed-restore.$(date +%Y%m%dT%H%M%S)
  mv ~/.pi/knowledge "$FAILED" && mv "$OLD" ~/.pi/knowledge
  echo "settings.json 恢复失败，已把旧库搬回 ~/.pi/knowledge（新库留在 $FAILED）" >&2
  exit 1
fi
python3 - "$HOME/.pi/agent/settings.json" <<'PY'
import json, sys
packages = json.load(open(sys.argv[1], encoding="utf-8")).get("packages")
assert isinstance(packages, list) and "npm:pi-knowledge@0.12.0" in packages, packages
print("settings.json 已回到 npm:pi-knowledge@0.12.0")
PY
# 重启 Pi；确认新的 ~/.pi/knowledge 能搜到已知关键词后再删 "$OLD"
```

旧版这段是 `rm -rf ~/.pi/knowledge && mv ...`：restore 失败、`$SNAP` 为空或还原出来的是
空目录时，`rm -rf` 先把生产库删了才轮到 `mv` 失败，旧库同时消失。现在删/移都在
`set -e` + 五道闸门之后（目录存在、库非空且≥512 字节、库能被 SQLite 打开且 `quick_check` 为
`ok` 且有表、`settings.json` 存在且 `packages` 里确实钉着 `npm:pi-knowledge@0.12.0`），旧库留成
一个带时间戳的 `~/.pi/knowledge.pre-restore.<时间>`；第二步 `mv` 失败会把旧库搬回去再 `exit 1`；
`settings.json` 的 `cp` 失败也把新库退到 `~/.pi/knowledge.failed-restore.<时间>` 并把旧库搬回，
不留“库已换、配置没换”的中间态。`settings.json` 与知识库来自同一条快照，
所以“回到 0.12.0”不再依赖 git 索引当时的状态。

`$SNAP`、`$TMPROOT`、`$OLD`、`$restored` 都是变量，不是占位符：写成 `restore <快照 ID>` 这类尖括号
形式会被 shell 当成输入重定向。先还原到 `$TMPROOT` 核对，再动 `~/.pi/knowledge`。
`$TMPROOT` 确认没用后才 `rm -rf "$TMPROOT"`；`$OLD` 要等新库搜得到已知关键词后再删。

## 闸门

- 第 **1、3、5、6** 项任一失败 → 不升级（这几项决定“升级后还能不能读、能不能回滚”）
- 第 **2、4** 项失败 → 记录为已知缺陷，仍可升级，但要在 `AGENTS.md` 里写明规避方式
- 这与上文「升级步骤（闸门通过之后）」一致：这里没有“六项全过”的说法，
  只有上面这两行。本文件不构成“可以升级”的结论；执行前需要重新采集一遍证据（版本会变）
