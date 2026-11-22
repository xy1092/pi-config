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
   unset SNAP
   SNAP=$(python3 scripts/pi-upgrade-gates.py backup --repo /run/media/xy/shandisk/restic-nixos --profile knowledge) || exit "$?"
   echo "$SNAP 已落盘"
   ```

   以下命令从仓库根目录 `~/.pi/agent` 执行。只有完整验证成功后才输出 ID。
   `backup` 固定预检的 knowledge.db、每个向量与配置的 SHA256/模式，按本次 summary ID
   在 `~/tmp` 全新目录实际还原，复核 host/tag/精确路径与全部文件成员，再重跑 SQLite/schema/FTS/向量/版本闸门。
   SQLite 先把 `knowledge.db` 与源里实际存在的 `-wal` 复制到 `~/tmp` 的私有目录，再在副本上做一致性与 schema/FTS 检查；
   **绝不在源目录里打开数据库**：即使只读打开，SQLite 也会在旁边生成 `-shm`/`-wal`，
   然后被验证器自己当成必需成员（干净快照反而报缺成员），备份后残留的 `-shm` 又让停机状态下的回滚被拒。
   数据库与源里**实际存在**的 WAL 都列入文件校验（checkpoint 后的零字节 WAL 是合法成员，且仍是必需的）；
   `-shm` 不列入必需成员：SQLite 打开就会重建，快照缺它不算失败，旧版因此把还原验证弄得一定失败。
   预检后文件被删除、向量被截断或内容变化、常规配置被替换为链接，都不会发布成功 ID。
   所有 Pi 进程必须已退出，防止备份期间 SQLite/WAL 与向量并发变化。
   链接配置捕获到私有 `~/tmp/knowledge-settings.*` 的常规文件，manifest 记录原始路径、
   readlink 目标、SHA256、目标文件模式与 ACL（ACL 也写到捕获副本上，快照核验时比对），
   恢复时用 `getfacl`/`setfacl --set-file` 原样复制，无法原样应用就失败。快照中的链接必须与 manifest 一致，恢复只读同快照副本，
   不读取外部链接当前目标。捕获目录自动清理；仅存链接的旧快照会被拒绝。
   非零 Restic 退出、缺失 ID、错误成员均失败关闭；`PYTHONOPTIMIZE=1` 不会绕过检查。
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
   python3 scripts/pi-upgrade-gates.py truncate-isolated "${PI_KNOWLEDGE_DIR:?先执行验证环境的隔离库设置}"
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
   必须确认整块退出 0 并保存它公布的 `$SNAP`。回滚会复核同一知识库、配置与可选配置捕获路径。
   禁止用裸 `restic backup` 代替：exit 3 也会留下同标签快照，但可能缺向量文件。
   回滚复用这个成功 ID；换 shell 时只填入保存的成功 ID，不能从同标签里自动挑最新。
3. 隔离构建新版本（`ONNXRUNTIME_NODE_INSTALL=skip npm ci && npm run build`，不要在
   `~/.pi/agent/npm` 里原地构建）
4. 先只改 `PI_KNOWLEDGE_DIR` 指向的隔离库做一次全流程（add/update/search/status/doctor）
5. 在同一 shell 先清掉隔离目录覆盖，再改 `settings.json` 的 `packages` 版本 → 启动 Pi → `knowledge_status` 看 schema 版本：

   ```bash
   unset PI_KNOWLEDGE_DIR OMP_KNOWLEDGE_DIR PI_CODING_AGENT_DIR OMP_CODING_AGENT_DIR
   python3 scripts/pi-upgrade-gates.py knowledge-production
   ```

6. 对 3 个真实项目各跑一次 `knowledge_search`，与前置步骤 3 的已知答案对照表比对文件名与行号

## 回滚

先退出升级后启动的全部 Pi 会话与索引进程，再运行下面的命令。回滚有两个互不替代的前置条件：

- **进程级互斥**：回滚全程持有 `~/.pi/knowledge-restore.lock`（`flock` 独占）。只有持锁者能写或删
  `~/.pi/knowledge-restore.json` 事务日志；第二个回滚抢不到锁就退出 1 并提示，不会去“恢复”别人
  正在用的日志（旧版因此会把 A 的日志删掉）。锁文件在目标目录之外，不要手工删它。
- **Pi 已退出**：WAL 模式下的 `BEGIN EXCLUSIVE` 拦不住读事务（读事务仍 `in_transaction=True`），
  因此闸门不再靠它对抗 WAL 语义，而是要求可观测状态：`~/.pi/knowledge/` 下没有 `knowledge.db-shm`，
  `knowledge.db-wal` 不存在或为空。检测到就 FAIL 并提示先停 Pi；停 Pi 后这两个文件仍在（崩溃会话
  留下的）时，确认没有 Pi 进程再显式加 `--force-after-stop`。写锁检查仍然保留，但它只是补刀。
  这个前置条件在交换前会**再查一次**（第一次检查之后的 Restic 验证要花几分钟，够一个读事务开起来），
  并且必须在闸门自己打开数据库之前：连接一旦建立，`-shm` 就是闸门自己共享的那份，再也区分不出外来读者。
  **日志恢复路径同样如此**：`~/.pi/knowledge-restore.json` 存在时，重跑会先按日志恢复旧库，
  这一步和首次回滚一样会搬走现用库，所以也要先满足同一前置条件（`--force-after-stop` 是唯一覆盖）。

```bash
python3 scripts/pi-upgrade-gates.py restore-knowledge --repo /run/media/xy/shandisk/restic-nixos --id "${SNAP:?先保存完整备份闸门成功公布的 ID}"
```

`restore-knowledge` 在任何生产目录移动前核对同一 ID 的 host/tag/精确路径、文件成员、
SQLite/schema/FTS/向量与配置版本；配置目标若是目录或符号链接立即拒绝。
配置通过 `restore-config` 同目录暂存、校验与 `os.replace`，模式取快照与现有文件权限的交集，
不会把 0600 扩成 0644；目标或父目录带 ACL 则失败，源带 ACL 时原样复制
（捕获副本也带 ACL、manifest 记录并在快照核验时比对），无法原样应用才失败。
替换前同步旧配置副本与 `~/.pi/knowledge-restore.json` 事务日志，再交换库与配置；
提交或回退期间推迟 SIGINT/SIGTERM，普通异常同时恢复两者。SIGKILL 后日志保留，
再次运行同一命令先按日志恢复两者并非零退出，确认现场后再单独重试回滚。
日志未清除前禁止启动 Pi；恢复日志失败时保留现场并按下段人工恢复。
旧库与旧配置保留在输出的唯一 `.pre-restore.*` 路径，验收搜索与 Pi 启动通过后再清理。
链接配置必须有同快照捕获副本，核对原始链接目标、SHA256 与模式后读取常规副本；
现用配置若为链接，需要先由操作者明确处理为常规文件，再执行回滚。
`$SNAP` 只填完整备份闸门成功公布的 ID；所有临时还原与捕获目录均在 `~/tmp`，由脚本清理。

人工恢复仅在自动日志恢复失败时进行：先保持 Pi 退出，读取日志的 `suffix` 和 `settings_existed`。
将现用 `knowledge/` 留作诊断，再把同后缀 `knowledge.pre-restore.*` 移回；
同后缀 `settings.json.pre-restore.*` 恢复到普通配置路径（原配置不存在则移除本次配置）。
确认库与配置都属于升级后的同一版本后，才移除日志并重试；不要只恢复其中一个。

## 闸门

- 第 **1、3、5、6** 项任一失败 → 不升级（这几项决定“升级后还能不能读、能不能回滚”）
- 第 **2、4** 项失败 → 记录为已知缺陷，仍可升级，但要在 `AGENTS.md` 里写明规避方式
- 这与上文「升级步骤（闸门通过之后）」一致：这里没有“六项全过”的说法，
  只有上面这两行。本文件不构成“可以升级”的结论；执行前需要重新采集一遍证据（版本会变）
