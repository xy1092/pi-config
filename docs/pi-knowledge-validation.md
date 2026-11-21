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
set -euo pipefail
mkdir -p "$HOME/tmp"
PROBE=$(mktemp -d "$HOME/tmp/kb-probe-XXXXXX")
export PI_KNOWLEDGE_DIR=$PROBE/knowledge   # 隔离库，不碰生产
# 立刻规范化：展开 `..` 与符号链接。后面所有块都基于这个绝对值，路径花样（
# `../..`）不会再把写/截断带到隔离库外面去。
PI_KNOWLEDGE_DIR=$(realpath -m -- "$PI_KNOWLEDGE_DIR")
export PI_KNOWLEDGE_DIR
mkdir -p "$(dirname "$PI_KNOWLEDGE_DIR")" "$HOME/tmp/kb-probe-src"
```

前置：

0. 仓库变量：下面的 restic 命令都显式带 `-r`。交互 shell 里没有 `RESTIC_REPOSITORY`
   （那是 `scripts/backup-restic.sh` 内部自己设的），省略 `-r` 只会得到
   `Fatal: Please specify repository location (-r or --repository-file)`（restic 0.18.1 实测，
   与 `docs/pi-upgrade.md` 的 Restic 快照节一致）：

   ```bash
   REPO=/run/media/xy/shandisk/restic-nixos
   ```

1. 生产库快照。**注意**：`scripts/backup-restic.sh` 只包含 `~/.pi/agent`（且排除
   npm/vendor/tmp），不含 `~/.pi/knowledge`，所以不能指望日常备份把它带上。
   备份与“确认真的落了盘”要写在**同一段**里，并且用的是这次 `backup` 自己报出来的 ID：
   旧写法先 `restic backup` 再查“同标签下有没有快照”，于是非零退出（3 表示源文件读取不全，11 表示仓库被锁）
   时块里仍然打印上一轮留下的那条 `preexisting` 快照 ID 并退出 0——那个 ID 什么也没有证明。

   ```bash
   set -euo pipefail            # `restic backup` 退出非 0 就停，不再打印任何“看起来成功”的 ID
   REPO=/run/media/xy/shandisk/restic-nixos
   TAG=pre-knowledge-upgrade    # `--tag` 是精确匹配，不要拼日期
   KB=$HOME/.pi/knowledge
   HOST=$(hostname)             # 外机用同路径同标签备份过，host 是唯一能把它们分开的字段
   # ID 取这次 backup 的 --json 汇总，且要求 backup 自己退出 0。
   # 退出 3 时仍可能有不完整快照和 summary，pipefail 会让赋值失败；11 是仓库被锁。
   unset SNAP                 # 失败后不能沿用上一轮的成功 ID
   SETTINGS=$HOME/.pi/agent/settings.json
   BACKUP_SNAP=$(restic -r "$REPO" backup "$KB" "$SETTINGS" --tag "$TAG" --json | python3 -c '
import json, sys

ids = [row.get("snapshot_id") for row in map(json.loads, filter(None, map(str.strip, sys.stdin)))
       if row.get("message_type") == "summary"]
assert len(ids) == 1 and isinstance(ids[0], str) and ids[0], "backup 没有唯一的 snapshot_id"
print(ids[0])')
   : "${BACKUP_SNAP:?没有拿到本次备份的快照 ID}"
   # 后置核对成功后才公布 SNAP；回滚只使用这次成功备份的 ID，不重新选择最新快照。
   restic -r "$REPO" snapshots "$BACKUP_SNAP" | grep -F "$TAG"
   restic -r "$REPO" snapshots "$BACKUP_SNAP" | grep -F "$HOST"
   restic -r "$REPO" snapshots "$BACKUP_SNAP" | grep -F "$KB"
   restic -r "$REPO" snapshots "$BACKUP_SNAP" | grep -F "$SETTINGS"
   SNAP=$BACKUP_SNAP
   : "${SNAP:?没有完成双路径备份}"
   echo "$SNAP 已落盘（tag=$TAG host=$HOST paths=$KB,$SETTINGS）"
   ```

   打印出一条 ID、并且路径与 host 核对都命中，才说明本次双路径备份成功。
   保存该成功 ID；同标签可能还有 exit 3 留下的不完整快照，不能据标签或时间推断完整性。
   不要用 `--latest 1` 选“最新那条”：它按 host+paths 分组
   （`snapshots --help`：`--latest n  only show the last n snapshots for each host and path`），
   同一对路径被另一台机器备份过就会给出两条（本机临时仓库实测：`nixos` 与 `other-machine`
   两条同路径同标签快照，`--latest 1 --json` 返回两条）。
2. Node 版本与 `better-sqlite3` 原生绑定兼容（本机 Node v24.21.0；0.12.0 自带
   `node_modules/better-sqlite3`，新版本要重新编译或换预编译包）
3. 采样一份"已知答案"的语料：取 3 个真实项目的 README/代码各一份，记录期望命中的
   文件名 + 行号，作为下面的对照表

## 必须验证的 6 项

分级：**1、3、5、6 项任一失败就不升级**；**2、4 项失败只记已知缺陷**（下面「闸门」一节以此为准）。

### 1. Markdown 锚点行号

把上表那两段输入写进 `$HOME/tmp/kb-probe-src/anchor.md`（第 4 行与第 6 行各一段），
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
   # 先规范化再判：`$HOME/tmp/kb-probe-x/../../.pi/knowledge` 的字符串前缀
   # 匹配 `$HOME/tmp/kb-probe-*`，解析后却是生产库。`/tmp/kb-probe-x/...` 不匹配
   # 当前 HOME 前缀。`realpath -m` 展开 `..` 与符号链接，库不存在时也能解析。
   KB=$(realpath -m -- "$PI_KNOWLEDGE_DIR")
   PROD=$(realpath -m -- "$HOME/.pi/knowledge")
   case "$KB" in
     "$HOME"/tmp/kb-probe-*) ;;
     *) echo "refusing: $KB 不是隔离验证库（必须在 $HOME/tmp/kb-probe-* 下）" >&2; exit 1 ;;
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
   # 文件本身也要解析再判：库根在隔离区不等于这个文件也在。`vectors/x.bin` 可以是指向库外的
   # 符号链接（`-f` 会跟着链接说“存在”，`ls` 只看名字），记录桩实测这一支把库外一个普通文件
   # 交给了 `truncate` 并退出 0；换文件名、换子目录、用链接都挡不住。`realpath -m` 解析到底，
   # 解析后必须仍是本库 `vectors/` 下的文件，且不能落进生产库。
   VEC=$(realpath -m -- "$VEC")
   case "$VEC" in
     "$KB"/vectors/*) ;;
     *) echo "refusing: $VEC 解析后不在 $KB/vectors/ 下（符号链接出界）" >&2; exit 1 ;;
   esac
   case "$VEC" in
     "$PROD"|"$PROD"/*) echo "refusing: $VEC 解析后落在生产库 $PROD" >&2; exit 1 ;;
   esac
   # 对实际打开的 inode 检查硬链接数，再通过同一 fd 截断；路径解析看不出硬链接。
   # O_NOFOLLOW 拒绝检查后被换成的符号链接，fstat/ftruncate 避免重新按路径打开。
   python3 - "$VEC" <<'PY'
   import os, stat, sys

   fd = os.open(sys.argv[1], os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK)
   try:
       info = os.fstat(fd)
       if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
           sys.exit("refusing: 向量必须是只有一个硬链接的普通文件")
       os.ftruncate(fd, info.st_size // 2)
       print(os.fstat(fd).st_size)
   finally:
       os.close(fd)
   PY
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
2. 快照：在退出 Pi 后重新完整执行前置步骤 1 的**双路径备份块**（知识库 + settings.json），
   必须确认整块退出 0 并保存它公布的 `$SNAP`。下方回滚块的 `want` 是这同一对路径。
   禁止用裸 `restic backup` 代替：exit 3 也会留下同标签快照，但可能缺向量文件。
   回滚复用这个成功 ID；换 shell 时只填入保存的成功 ID，不能从同标签里自动挑最新。
3. 隔离构建新版本（`ONNXRUNTIME_NODE_INSTALL=skip npm ci && npm run build`，不要在
   `~/.pi/agent/npm` 里原地构建）
4. 先只改 `PI_KNOWLEDGE_DIR` 指向的隔离库做一次全流程（add/update/search/status/doctor）
5. 改 `settings.json` 的 `packages` 版本 → 启动 Pi → `knowledge_status` 看 schema 版本
6. 对 3 个真实项目各跑一次 `knowledge_search`，与前置步骤 3 的已知答案对照表比对文件名与行号

## 回滚

```bash
set -euo pipefail        # 任何一步失败就停：下面的替换不会在“半成品”上执行
cd ~/.pi/agent
REPO=/run/media/xy/shandisk/restic-nixos
HOST=$(hostname)         # 外机用同路径同标签备份过，host 是唯一能把它分开的字段
# 1. 只复用完整备份块成功公布的 ID；缺失时停止，禁止按标签/时间回退到不完整快照。
: "${SNAP:?先执行双路径备份块；换 shell 时填入该块退出 0 后保存的成功 ID}"
restic -r "$REPO" snapshots "$SNAP" --json | python3 -c '
import json, sys
host, tag, selected, *paths = sys.argv[1:]
want = sorted(paths)
rows = json.load(sys.stdin)
assert len(rows) == 1, "本次成功 ID 必须唯一"
row = rows[0]
assert row["id"].startswith(selected), "快照 ID 不符"
assert row["hostname"] == host and sorted(row["paths"]) == want, "快照 host/paths 不符"
assert tag in row.get("tags", []), "快照标签不符"
print(row["id"])' "$HOST" pre-knowledge-upgrade "$SNAP" /home/xy/.pi/knowledge /home/xy/.pi/agent/settings.json
: "${SNAP:?没有本次成功 ID}"
echo "$SNAP"
# 2. 复核这条快照自己的标签、路径与 host（不根据分组名猜；0.18.1 查单条是 `snapshots ID`，
#    没有 `snapshot` 子命令，输出带 Host 列）
restic -r "$REPO" snapshots "$SNAP" | grep -F 'pre-knowledge-upgrade'
restic -r "$REPO" snapshots "$SNAP" | grep -F '/home/xy/.pi/knowledge'
restic -r "$REPO" snapshots "$SNAP" | grep -F "$HOST"
# 3. 还原到**一个全新的空目录**：restic restore 不删除目标里快照没有的文件，
#    复用 /tmp/restore 时上一次的 knowledge.db 会留着，下面第 4 步的 test -s 就被旧文件骗过。
mkdir -p "$HOME/tmp"
TMPROOT=$(mktemp -d "$HOME/tmp/knowledge-restore.XXXXXX")
restic -r "$REPO" restore "$SNAP" --target "$TMPROOT"
restored="$TMPROOT/home/xy/.pi/knowledge"
restored_settings="$TMPROOT/home/xy/.pi/agent/settings.json"
# 4. 所有闸门都在**动生产目录之前**跑：目录存在、库能被 SQLite 真正打开且是知识库、settings.json
#    存在且 packages 里恰好钉着 0.12.0。旧写法只查 16 字节头 + 512 字节，一个 512 字节的伪库
#    （头正确、内容是垃圾）能过闸门，SQLite 打开时才报 file is not a database；settings.json
#    用的是字符串 grep，`note` 字段里恰好写着这个版本号、或者实际是 0.12.0-beta.1 都能过。
test -d "$restored"
test -s "$restored/knowledge.db"
test "$(stat -c %s "$restored/knowledge.db")" -ge 512
python3 - "$restored/knowledge.db" <<'PY'
# `mode=ro&immutable=1`：只读地真打开一次，不建 -shm/-wal（备份前已退出 Pi，快照里没有 WAL）。
# 伪库在这里就会报错：头对、内容不对的文件得到 `file is not a database` 或 `database disk image is malformed`。
import re, sqlite3, sys, uuid

# 按 0.12.0 的 SCHEMA_SQL 校验表和必需列（已装 sqlite.js），并检查唯一版本记录、外键和 FTS。
# 只有同名表（例如每张表仅有 id）仍会让旧版启动查询失败，不能作为回滚点。
required = {
    "schema_version": "version".split(),
    "knowledge_bases": "id name description source_path source_type source_options created_at updated_at chunk_count file_count embedding_model embedding_signature embedding_dimension status".split(),
    "chunks": "id kb_id content_hash content content_tokenized file_path file_type start_line end_line metadata_json indexed_at".split(),
    "indexing_jobs": "kb_id operation status phase message started_at updated_at last_progress_at processed_files processed_chunks total_files skipped_total added_chunks removed_chunks unchanged_chunks error_message".split(),
    "symbols": "id kb_id name normalized_name kind file_path file_type start_line end_line container_name signature text metadata_json indexed_at".split(),
    "chunks_fts": "content_tokenized".split(),
}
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
missing = sorted(set(required) - set(tables))
if missing:
    sys.exit("回滚中止：%s 缺少知识库的表 %s（实际有：%s）"
             % (sys.argv[1], ", ".join(missing), ", ".join(tables)))
# 表名相同不代表旧版本能查询：必须有旧版实际使用的列和已知 schema 版本。
for table, columns in required.items():
    actual = {row[1] for row in con.execute("pragma table_info(%s)" % table)}
    absent = sorted(set(columns) - actual)
    if absent:
        sys.exit("回滚中止：%s 缺少列 %s" % (table, ", ".join(absent)))
versions = con.execute("select version from schema_version").fetchall()
if versions != [(5,)]:
    sys.exit("回滚中止：0.12.0 需要 schema_version=5 的唯一记录，实际 %r" % (versions,))
if con.execute("pragma foreign_key_check").fetchall():
    sys.exit("回滚中止：知识库有外键损坏")
try:
    # FTS5 的外部内容表和三个同步触发器缺一不可。只做一次空 MATCH 证明不了索引完整。
    sql = con.execute("select sql from sqlite_master where name='chunks_fts'").fetchone()[0]
    compact = re.sub(r"\s+", "", sql).lower()
    expected = "createvirtualtablechunks_ftsusingfts5(content_tokenized,content=chunks,content_rowid=rowid)"
    if compact != expected:
        sys.exit("回滚中止：FTS 必须关联 chunks 的 content_tokenized/rowid")
    triggers = {row[0] for row in con.execute("select name from sqlite_master where type='trigger' and tbl_name='chunks'")}
    if not {"chunks_ai", "chunks_ad", "chunks_au"} <= triggers:
        sys.exit("回滚中止：FTS 缺少同步触发器")
    # 只在内存副本上执行 FTS 完整性与增/改/删探针，快照文件始终只读。
    probe = sqlite3.connect(":memory:")
    con.backup(probe)
    probe.execute("insert into chunks_fts(chunks_fts, rank) values('integrity-check', 1)")
    token = "rollbackprobe" + uuid.uuid4().hex
    probe.execute("insert into knowledge_bases(id,name,created_at,updated_at) values(?,?,0,0)", (token, token))
    probe.execute("insert into chunks(id,kb_id,content_hash,content,content_tokenized,file_path,indexed_at) values(?,?,?,?,?,?,0)",
                  (token, token, token, token, token, token))
    rowid = probe.execute("select rowid from chunks where id=?", (token,)).fetchone()[0]
    def matches(word):
        return probe.execute("select rowid from chunks_fts where chunks_fts match ?", (word,)).fetchall()
    if matches(token) != [(rowid,)]:
        sys.exit("回滚中止：FTS INSERT 同步失败")
    newer = token + "updated"
    probe.execute("update chunks set content_tokenized=? where id=?", (newer, token))
    if matches(token) or matches(newer) != [(rowid,)]:
        sys.exit("回滚中止：FTS UPDATE 同步失败")
    probe.execute("delete from chunks where id=?", (token,))
    if matches(newer):
        sys.exit("回滚中止：FTS DELETE 同步失败")
except sqlite3.DatabaseError as error:
    sys.exit("回滚中止：FTS 完整性或同步检查失败（%s）" % error)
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
if not isinstance(packages, list):
    sys.exit("回滚中止：%s 没有 packages 列表（实际是 %r）" % (sys.argv[1], packages))
# pi-knowledge 这一条必须**恰好一条**且正是 want：`want in packages` 的写法在同时列出
# `npm:pi-knowledge@0.12.0` 与 `npm:pi-knowledge@0.15.0` 时也过，而那样 Pi 起哪个版本不确定。
sources = [entry.get("source") if isinstance(entry, dict) else entry for entry in packages]
pins = [source for source in sources if isinstance(source, str)
        and (source == "npm:pi-knowledge" or source.startswith("npm:pi-knowledge@"))]
if pins != [want]:
    sys.exit("回滚中止：%s 的 packages 里 pi-knowledge 必须恰好一条且是 %s（实际是 %r）"
             % (sys.argv[1], want, pins))
print("settings.json 的 packages 钉着 " + want)
PY
# 5. 旧库先挪到一个**本次新建**的备份名：固定的 .pre-restore 若已存在，mv 会按目录语义
#    把旧库塞到它里面（实测 .pre-restore/knowledge/knowledge.db），回滚点就不是你以为的那个路径。
#    第二步失败时把旧库搬回去，不留“库已经不在了”的中间态。
OLD=~/.pi/knowledge.pre-restore.$(date +%Y%m%dT%H%M%S)
SETTINGS=~/.pi/agent/settings.json
SETTINGS_OLD=$SETTINGS.pre-restore.$(date +%Y%m%dT%H%M%S)
NEW=$SETTINGS.new.$$
FAILED=~/.pi/knowledge.failed-restore.$(date +%Y%m%dT%H%M%S)
# 所有名字先判冲突；含悬空符号链接也算已占用。失败时生产库和配置尚未移动。
for destination in "$OLD" "$SETTINGS_OLD" "$NEW" "$FAILED"; do
  if [ -e "$destination" ] || [ -L "$destination" ]; then
    echo "回滚中止：备份/临时目标已存在：$destination" >&2
    exit 1
  fi
done
mv ~/.pi/knowledge "$OLD"
if ! mv "$restored" ~/.pi/knowledge; then mv "$OLD" ~/.pi/knowledge; exit 1; fi
# 6. settings.json 也从**同一条快照**里恢复（上面第 4 步已经验过它确实是 0.12.0），不用 git：升级版本可能已经提交或暂存，
#    `git restore -- settings.json` 会成功退出却把升级版留在工作树里。
#    写法是“备份旧文件 → 写同目录临时文件 → 校验 → 原子 mv”，**不是**直接 `cp` 到目标上：
#    记录桩实测 `cp` 把目标写坏后返回 11 时，块退出 1、旧库也搬回了，但目标 settings.json 留在
#    truncated 状态——配置只剩半截，Pi 起不来，而且后面没有任何一步会把它修回来。
#    库换完之后的任何失败都走 settings_bail：把新库退到 .failed-restore、旧库搬回。
settings_bail() {
  rm -f "$NEW"
  mv ~/.pi/knowledge "$FAILED"
  mv "$OLD" ~/.pi/knowledge
  echo "$1：已把旧库搬回 ~/.pi/knowledge（新库留在 $FAILED，settings.json 未改动）" >&2
  exit 1
}
cp -a "$SETTINGS" "$SETTINGS_OLD" || settings_bail "settings.json 备份失败"
cp -a "$restored_settings" "$NEW" || settings_bail "settings.json 临时副本写入失败"
if ! python3 - "$NEW" <<'PY'
import json, sys

data = json.load(open(sys.argv[1], encoding="utf-8"))
packages = data.get("packages") if isinstance(data, dict) else None
if not isinstance(packages, list):
    sys.exit("packages 必须是列表")
sources = [entry.get("source") if isinstance(entry, dict) else entry for entry in packages]
pins = [source for source in sources if isinstance(source, str)
        and (source == "npm:pi-knowledge" or source.startswith("npm:pi-knowledge@"))]
if pins != ["npm:pi-knowledge@0.12.0"]:
    sys.exit("临时文件不是 0.12.0 的配置：%r" % (pins,))
PY
then
  settings_bail "settings.json 临时文件校验失败"
fi
# 同目录 rename：目标要么是旧的整份、要么是新的整份，不会出现“写了一半”的文件
mv -f "$NEW" "$SETTINGS" || settings_bail "settings.json 原子替换失败"
python3 - "$SETTINGS" <<'PY'
import json, sys

packages = json.load(open(sys.argv[1], encoding="utf-8")).get("packages")
if not isinstance(packages, list):
    sys.exit("packages 必须是列表")
sources = [entry.get("source") if isinstance(entry, dict) else entry for entry in packages]
pins = [source for source in sources if isinstance(source, str)
        and (source == "npm:pi-knowledge" or source.startswith("npm:pi-knowledge@"))]
assert pins == ["npm:pi-knowledge@0.12.0"], pins
print("settings.json 已回到 npm:pi-knowledge@0.12.0")
PY
# 重启 Pi；确认新的 ~/.pi/knowledge 能搜到已知关键词后再删 "$OLD" 与 "$SETTINGS_OLD"

```

旧版这段是 `rm -rf ~/.pi/knowledge && mv ...`：restore 失败、`$SNAP` 为空或还原出来的是
空目录时，`rm -rf` 先把生产库删了才轮到 `mv` 失败，旧库同时消失。现在删/移都在
`set -e` + 五道闸门之后（目录存在、库非空且≥512 字节、库能被 SQLite 打且 `quick_check` 为
`ok` **且具备 0.12.0 的表、必需列、schema 版本、关联 chunks 的 FTS、完整索引与增改删同步**、`settings.json` 存在且
`packages` 里 pi-knowledge **恰好一条**且正是 `npm:pi-knowledge@0.12.0`），旧库留成
一个带时间戳的 `~/.pi/knowledge.pre-restore.<时间>`；第二步 `mv` 失败会把旧库搬回去再 `exit 1`。
`settings.json` 用“暂存→校验→原子 `mv`”，**不**直接写目标：旧写法 `cp -a` 把目标写坏后返回 11，
库搬回了、配置却留在 truncated 状态（半生效）。现在库换完之后的任何一步失败（备份/临时副本/
校验/`mv`）都走 `settings_bail`：新库退到 `~/.pi/knowledge.failed-restore.<时间>`、旧库搬回、
`settings.json` 保持旧内容。`settings.json` 与知识库来自同一条快照，所以“回到 0.12.0”
不再依赖 git 索引当时的状态。

`$SNAP`、`$TMPROOT`、`$OLD`、`$restored`、`$SETTINGS_OLD` 都是变量，不是占位符：写成
`restore <快照 ID>` 这类尖括号形式会被 shell 当成输入重定向。先还原到 `$TMPROOT` 核对，再动
`~/.pi/knowledge`。`$TMPROOT` 确认没用后才 `rm -rf "$TMPROOT"`；`$OLD` 与 `$SETTINGS_OLD`
要等新库搜得到已知关键词、Pi 能正常启动后再删。

## 闸门

- 第 **1、3、5、6** 项任一失败 → 不升级（这几项决定“升级后还能不能读、能不能回滚”）
- 第 **2、4** 项失败 → 记录为已知缺陷，仍可升级，但要在 `AGENTS.md` 里写明规避方式
- 这与上文「升级步骤（闸门通过之后）」一致：这里没有“六项全过”的说法，
  只有上面这两行。本文件不构成“可以升级”的结论；执行前需要重新采集一遍证据（版本会变）
