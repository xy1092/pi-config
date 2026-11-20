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
   备份完用 `restic -r "$REPO" snapshots --tag pre-knowledge-upgrade --path /home/xy/.pi/knowledge`
   确认真的落了盘（`--tag` 是精确匹配，不要给标签拼日期）。
   必须带 `--path`：`--latest 1` 是「每个 host+paths 分组各取最新一条」而不是全局最新
   （restic 0.18.1 的 `snapshots --help`：`--latest n  only show the last n snapshots for
   each host and path`），只写 `--latest 1` 会把 `/home/xy/.pi/agent` 等其它路径的最新快照
   也列出来，看到一条新快照不代表这次的 `~/.pi/knowledge` 被备份了。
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
2. 把 `vectors/` 里对应的向量文件截断（`truncate -s 50% <file>`）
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

1. 从 restic 还原 `~/.pi/knowledge` 到 `/tmp/restore-test`
2. 用 0.12.0 指向它搜索已知关键词

- 判据：旧版本能正常读还原出来的库（否则"能升级"就等于"不能回滚"）

## 升级步骤（闸门通过之后）

1. 退出所有 Pi 会话（索引进程持有 SQLite）
2. 快照：`restic -r "$REPO" backup ~/.pi/knowledge ~/.pi/agent/settings.json --tag pre-knowledge-upgrade`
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
# 1. 选 ID：先按标签+路径筛选到唯一一组再取（--latest 1 是每组一条，不是全局最新一条）
#    这里不能再加 --group-by：0.18.1 的 --json 配 --group-by 输出的是分组结构
#    [{group_key, snapshots:[…]}]，`--path` 已经把分组收敛到唯一一组了。
SNAP=$(restic -r "$REPO" snapshots --tag pre-knowledge-upgrade \
  --path /home/xy/.pi/knowledge --latest 1 --json \
  | python3 -c 'import json,sys; rows=json.load(sys.stdin); assert len(rows)==1, rows; print(rows[0]["short_id"])')
echo "$SNAP"
# 2. 复核这条快照自己的标签与路径（不根据分组名猜；查单条是 `snapshots ID`）
restic -r "$REPO" snapshots "$SNAP" | grep -F 'pre-knowledge-upgrade'
restic -r "$REPO" snapshots "$SNAP" | grep -F '/home/xy/.pi/knowledge'
# 3. 先还原到临时目录
restic -r "$REPO" restore "$SNAP" --target /tmp/restore
# 4. 校验成功才动生产目录：目录非空 + 是一个 SQLite 文件（本机没有 sqlite3 二进制，直接看文件头）
restored=/tmp/restore/home/xy/.pi/knowledge
test -d "$restored" && test -s "$restored/knowledge.db"
head -c 15 "$restored/knowledge.db" | grep -q 'SQLite format 3'
# 5. 四步校验都过了才替换：旧库先挪开（比直接删多一条退路）
mv ~/.pi/knowledge ~/.pi/knowledge.pre-restore && mv "$restored" ~/.pi/knowledge
git checkout -- settings.json        # 回到 0.12.0
# 重启 Pi；确认新的 ~/.pi/knowledge 能搜到已知关键词后再删 ~/.pi/knowledge.pre-restore
```

旧版这段是 `rm -rf ~/.pi/knowledge && mv ...`：restore 失败、`$SNAP` 为空或还原出来的是
空目录时，`rm -rf` 先把生产库删了才轮到 `mv` 失败，旧库同时消失。现在删/移都在
`set -e` + 四道 `test` 之后，且用 `mv` 把旧库留成 `~/.pi/knowledge.pre-restore`。

`$SNAP` 是变量，不是占位符：写成带尖括号的 `restore` 占位会被 shell 当成输入重定向。
先 `--target /tmp/restore` 核对，再动 `~/.pi/knowledge`。

## 闸门

- 第 **1、3、5、6** 项任一失败 → 不升级（这几项决定“升级后还能不能读、能不能回滚”）
- 第 **2、4** 项失败 → 记录为已知缺陷，仍可升级，但要在 `AGENTS.md` 里写明规避方式
- 这与上文「升级步骤（闸门通过之后）」一致：这里没有“六项全过”的说法，
  只有上面这两行。本文件不构成“可以升级”的结论；执行前需要重新采集一遍证据（版本会变）
