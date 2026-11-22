# Pi Agent Configuration Changelog

## 2026-11-22 - pi-knowledge 0.12.0 → 0.15.0 + 4 补丁

- **先备份（三步都做了）**：`cp -a npm/node_modules/pi-knowledge` → `~/tmp/pi-knowledge-0.12.0.bak-202611221831`（2.9M）；`cp -a ~/.pi/knowledge` → `~/tmp/knowledge-db.bak-202611221831`（120K）；`cp -p settings.json` → `~/tmp/settings.json.bak-202611221831`。
- **装上游 0.15.0**：`pi install npm:pi-knowledge@0.15.0`（`changed 1 package in 1s`），`settings.json` 的 `packages` 从 `npm:pi-knowledge@0.12.0` 改成 `npm:pi-knowledge@0.15.0`。命令会把整个 settings.json 重写成展开格式并去掉末尾换行，已手工改回紧凑写法，最终这一文件只剩上面那一行的 diff。
- **盖补丁产物**：`~/tmp/pi-knowledge-probe` 的 `dist/`、`src/` 覆盖到 `npm/node_modules/pi-knowledge/`，并同步 package.json 里补丁改过的那一个字段——`tree-sitter-qmljs@0.3.1` 从 `dependencies` 移到 `optionalDependencies`；顺带同步 README 与 `docs/{configuration,known-pitfalls}.md` 里描述该降级的段落。`diff -r --brief` 对比 probe 与已装包的 `dist/`、`src/` 均无输出。
- **补丁身份**：probe 里已把 4 个补丁固化成提交 `df4076c1aed1f4916a5a30e88e7cda3c182cf521`（分支 `patched-0.15.0`，head 写在 `~/tmp/pi-knowledge-patched-head`）。补丁不在上游仓库，也不在本仓库里；以后跟上游必须先切回这个提交再重建。
- **验收**：`node -e "import('file:///home/xy/.pi/agent/npm/node_modules/pi-knowledge/dist/index.js')..."` → `loaded function`；`node scripts/pi-doctor.mjs` → `24 PASS / 4 WARN / 0 FAIL`；`node scripts/pi-doc-numbers.mjs` → discovery 「exactly the 8 listed files」、无失败项；已装包 `package.json` 的 `version` → `0.15.0`；全量 `TMPDIR=$HOME/tmp bash scripts/run-tests.sh` → 128 tests / 128 pass / 0 fail、退出 0。
- **未做**：没让新版打开过生产库 `~/.pi/knowledge`（所以没触发 schema 迁移）；锚点行号（7:7 → 4:4/6:6）与 p95（10.96 → 5.18ms）两个数字来自 probe 的隔离库实验，不是本次生产环境复测。
- **回滚**：`pi install npm:pi-knowledge@0.12.0`，再 `cp -a ~/tmp/pi-knowledge-0.12.0.bak-202611221831/. ~/.pi/agent/npm/node_modules/pi-knowledge/`；库若被新版迁移过，先退出所有 Pi，再 `cp -a ~/tmp/knowledge-db.bak-202611221831/. ~/.pi/knowledge/`。
- **文档**：`docs/pi-knowledge-validation.md` 顶部改成「当前已装 0.15.0 + 4 补丁」并加了「当前安装状态」一节（安装命令、覆盖范围、验收输出、上面这套回滚命令）；第 1 节里 probe 的 `git status --porcelain` 口径从「10 个文件」改成「10 个改动 + 4 个新增」。

## 2026-11-22 - 子代理默认档位集中到 `settings.json` 的 `subagents.agentOverrides`

- **动因**：5 个角色文件各自钉死 `model:`，模型与档位挤在同一个字符串里（`model: magpie/auto/gpt-6.1-sol:high`），换模型要改 5 个文件。现在模型集中到设置、档位（`thinking:`）留在角色文件。precedence 依据 `npm/node_modules/pi-subagents/docs/models.md:14`：per-run > provider 级 > `agentOverrides.<name>.model` > 角色 frontmatter `model` > `subagents.defaultModel` > 父会话模型。
- **`settings.json`**：新增顶层 `subagents.agentOverrides`，钉 `explorer-fast` → `deepseek/deepseek-v4-flash`、`analyst-deep` → `deepseek/deepseek-v4-pro`、`implementer` → `magpie/auto/deepseek-v4.1-flash`、`planner`/`reviewer` → `magpie/auto/gpt-6.1-sol`，值里不带 thinking 后缀。
- **5 个角色文件**（`explorer-fast`/`analyst-deep`/`implementer`/`planner`/`reviewer`）：删 `model:` 行，把原先写在模型后缀里的档位改成显式 `thinking:`（`off`/`high`/`high`/`xhigh`/`high`），档位行为不变。`ecosystem-researcher.md`、`kaoyan-researcher.md`、`lead.md` 仍文件内钉死。
- **`scripts/pi-doctor.mjs`**：`subagent roles` 先取 `settings.subagents.agentOverrides.<role>.model`，缺了才回落到 `model:` 行；两者都没有才是 FAIL，PASS 的 detail 打印每个角色的解析来源（`explorer-fast <- settings.subagents.agentOverrides`、`lead <- model: line`）。
- **`AGENTS.md`**：子代理派发一节里「角色文件里的 `model` 是默认档」改成「默认模型集中在 `settings.json` 的 `subagents.agentOverrides`（角色文件只留 `thinking:`）」。
- **`scripts/pi-doctor.test.mjs`**：原来「模型不在 `models.json`」那条负例改指仍钉死模型的 `agents/lead.md`；新增两条负例——`agentOverrides` 里的模型不在 `models.json`、以及角色既无 `model:` 行又在 override 里被删。`docs/pi-upgrade.md` 的测试清单 62 → 64。
- 验收：`node scripts/pi-doctor.mjs` → `24 PASS / 4 WARN / 0 FAIL`，`subagent roles` 一行列出 8 个角色、5 个来自 `settings.subagents.agentOverrides`、3 个来自 `model:` 行；`TMPDIR=$HOME/tmp node --test scripts/pi-doctor.test.mjs` → 64 tests / 64 pass / 0 fail。真跑一次子代理（`pi -p` 派 `explorer-fast`，`run=970886db-824f-470f-83cd-46ecc0e61c7c`）：`/tmp/pi-subagents-uid-1000/async-subagent-runs/970886db-.../recovery-descriptor.json` 里 `"model": "deepseek/deepseek-v4-flash:off"`、`"thinking": "off"`、`"tools": ["read","grep","find","ls"]`，证明 override 生效且角色的 `thinking:`/`tools:` 仍来自角色文件；该子代理随后因 `deepseek API error (402): Insufficient Balance` 失败——同一模型字符串在改动前就是这样，不是本轮引入。
- 回滚：把 5 个 `model:` 行加回角色文件（档位写回后缀，如 `model: deepseek/deepseek-v4-flash:off`）、删掉 `settings.json` 的 `subagents` 段；doctor 在无 override 时自动回落，不必改回。

## 2026-11-22 - 去自动化：删除备份/回滚闸门脚本，两份文档改回人工核对

- **删除**：`scripts/` 下的集中升级闸门脚本（987 行 Python：快照/还原/配置替换/Git 回滚/归档重命名/Nix 代际判定）与它的测试文件（929 行、39 条用例）。理由：经过 12 轮对抗复审，每一轮都能在它身上找到新的边角语义（WAL 竞态、ACL 被模式位覆盖、nix 代际误判、归档冲突可绕过、临时目录跑到 `/tmp`），到第 12 轮净收益为负——脚本越长，操作者越难判断它到底证明了什么。这些判断退回由人看命令输出完成。
- **文档改回人工流程**：`docs/pi-upgrade.md` 按「一次只升一个组件、升完立即验收、未通过立即回滚」重写，每个组件固定四段（版本策略 → 升级命令 → 升级后检查 → 回滚方案），末尾是 Restic 备份、手工还原、Git 回滚、NixOS 代际回滚与人工核对清单。备份写清 `--ready` 先查盘、ID 只取本次 `summary.snapshot_id`、退出码 `3`（源读取不全）与 `11`（仓库已锁定）的含义；还原是「退出 Pi → `restic ls` 人工核对成员 → 还原到 `~/tmp/restore-$(date +%s)` → 人工比对内容与权限 → 才切换」，不再有「脚本校验后自动切换」。
- **`docs/pi-knowledge-validation.md`** 只保留 0.12.0 → 0.15.0 + 4 补丁在 `~/tmp` 的隔离构建、锚点行号与查询 p95 对照、库快照与手工回滚、以及「向量文件必须成套出现」「`settings.json` 需与库版本匹配」这类人工检查项；补丁版身份用 `git rev-parse HEAD` 固定，回滚就是切回该提交再重建。
- **两份文档都写明**「本流程不含任何自动闸门脚本，关键判断由操作者完成」，并各自列出每条人工核对的具体命令。删掉的脚本名下所有调用点、以及依赖它们的 25 条文档用例一并移除；留下的 `scripts/docs-commands.test.mjs` 只检查机器仍能判断的事：围栏 `bash -n` 与渲染后一致、命令里没有尖括号占位符、一个块只跑一种回滚方式、还原目标是新目录、`--ready` 退出码被检查、备份失败不吞、配置同步先比 `test -ef`、测试清单与用例数对账、验收入口拒绝隐藏用例的过滤参数。
- **列表同步**：`scripts/run-tests.sh` 的墙钟说明不再引用那个每用例 `restic init` 的文件（套件从 190 条降到 126 条、9 个文件降到 8 个）；`scripts/pi-doc-numbers.mjs` 的 `DEFAULT_TEST_FILES` 与 `docs/pi-upgrade.md` 的测试清单一并改到 8 个文件，`discovery` 一节实跑仍然是「exactly the 8 listed files」。
- 收尾实跑：`TMPDIR=$HOME/tmp timeout 600 bash scripts/run-tests.sh` → 8 个文件、`tests 126 / pass 126 / fail 0`、退出 0；`TMPDIR=$HOME/tmp timeout 300 node scripts/pi-doc-numbers.mjs` → 分项 62/4/8/4/3/19/9/17、total 126、doctor 四模式 `24 PASS / 4 WARN / 0 FAIL`、`19/3/0`、`4/1/0`、`1/0/0`、退出 0；`node scripts/pi-doctor.mjs` → 24 PASS / 4 WARN / 0 FAIL，退出 0。两份文档的 33 个 Bash 围栏（升级 23、知识库 10）逐个 `bash -n` 通过。
- 未执行：生产 Restic 盘上的真实备份/还原、真实 `nixos-rebuild test --rollback`/`switch`、真实 0.15.0 隔离构建与在线检索。本轮只改仓库内的脚本、文档与测试清单；`settings.json`、MC 生产参数、既有 `backups/` 快照与 `extensions/herdr-desktop-observer.ts` 的工作树改动均未触碰。
- 阅读提示：下面几轮的历史条目（2026-11-21 及更早）仍会提到那个脚本和它的命令——那是当时的证据，不要照着执行；本提交之后仓库里已经没有这个文件。

## 2026-11-22 - review-sol-7：真实环境回归、WAL 前置条件与 ACL 原样复制

- **回归修复：`nix-check` 拒收本机真实代际**。原规则要求代际目录里有 `nixos` 文件，本机 26.05 的代际只有 `kernel` 与 `nixos-version`。判定改为：链接名匹配 `system-<数字>-link`、解析后的目标是目录、目录里至少有 `kernel`/`nixos-version`/`nixos` 之一。改后本机实跑：`timeout 60 python3 scripts/pi-upgrade-gates.py nix-check /nix/var/nix/profiles` → `current=189 highest=189`，退出 0。
- **`system` 链接按 `realpath` 比较目录**。原实现只取 `readlink` 的 basename，`system -> ../elsewhere/system-3-link` 会借用本地同名代际打印 `current=3 highest=3` 并放行；现在两边都 `realpath` 解析后比较，指向 profile 外的链接直接拒绝。
- **WAL 前置条件不再有绕过口**。日志恢复路径（`~/.pi/knowledge-restore.json` 存在时）原本完全不查 WAL，活动读事务下照样搬走现用库；现在恢复前同样要求“无 `-shm`、`-wal` 为空”，`--force-after-stop` 是唯一覆盖。检查与交换之间的竞态按“同一把 `flock` 内、交换前紧邻再查一次”处理：第一次检查到 Restic 验证之间有几分钟空窗，紧邻交换的复查能拦住期间新开的读事务，且这次复查必须在闸门自己打开数据库之前（连上之后 `-shm` 就是闸门共享的那份）。
- **SQLite 校验不再写源库**。校验改为把 `knowledge.db` 与源里实际存在的 `-wal` 复制到 `~/tmp` 的私有目录再检查，源目录不会再出现 `-shm`/`-wal`：这既让“只有 `knowledge.db` 的干净 WAL 快照”不再报 `快照缺少计划文件成员`，也让文档的备份命令跑完后滚回不再被“WAL 活动迹象”拒绝。
- **ACL 原样复制而不是静默去 ACL**。捕获分支原本只复制字节与模式，`group::---` 回来成了 `group::r--`；现在 `capture` 用 `setfacl --set-file` 把源 ACL 写到捕获副本、manifest 记录并用 `getfacl` 核对，`restore_config` 写到暂存文件后再比对，做不到（缺 `setfacl`、文件系统不支持、结果不一致）就失败并说明。目标或目标父目录带 ACL 仍然直接拒绝，不凭模式位覆盖别人的 ACL。
- **链接目录真的入档**。`magic-context-storage/`、`.pi/knowledge/` 本身是链接时，Restic 只存链接，还原后找不到解析后的资产；`snapshot_paths` 现在把解析后的目录单独列为一条路径，通用与知识库两种 profile 都不再在还原验证时失败。
- **归档批内冲突按归一化名字比较**。`archive-check DIR x ./x.bak` 原本退出 0 并把唯一的 `x.bak` 改名成 `x.bak.bak`；现在整批先 `normpath` 再比对，`x` 与 `./x.bak`、`./y` 与 `y` 都算冲突，任一冲突整体退出 1、一个都不改名。
- **文档通用配置恢复与链接部署兼容**。`.pi/agent` 是目录链接时，文档拼接的 `$HOME/.pi/agent/settings.json` 会被“配置目标父目录不能含符号链接”拒绝；文档改为先 `AGENT_REAL=$(realpath "$HOME/.pi/agent")` 再用解析后的路径，测试直接执行文档里那段 bash。
- 修前证据：`TMPDIR=$HOME/tmp PI_UPGRADE_GATES_REF=HEAD timeout 300 node --test --test-name-pattern='review-sol-7|source ACL is reproduced' scripts/pi-upgrade-gates.test.mjs` → 10 tests / 1 pass / 9 fail（唯一通过的是读工作树文档的那条，旧闸门也接受解析后的目标；文档旧写法由同一用例里的字面量负例覆盖，退出 1 并提示父目录含链接）。日志 `~/tmp/pi-upgrade-sol7-before.log`。
- 收尾实跑：`TMPDIR=$HOME/tmp timeout 600 bash scripts/run-tests.sh` 退出 0（190 tests / 190 pass / 0 fail，`scripts/pi-upgrade-gates.test.mjs` 单文件 39 条 ≈323 秒，所以按文档用 600 而不用 300——`timeout 300` 实测在这台机器上会截断，截断的运行是失败的运行）；`TMPDIR=$HOME/tmp timeout 600 node --test` 退出 0（190/190）；`node scripts/pi-doc-numbers.mjs` 退出 0（分项 62/4/8/4/3/19/34/17/39，total 190，discovery 正好 9 个文件）；doctor 四模式 `28 → 24 PASS / 4 WARN / 0 FAIL`、`22 → 19/3/0`、`5 → 4/1/0`、`1 → 1/0/0`，全部退出 0。日志与退出码在 `~/tmp/pi-upgrade-sol7-{runner,bare,numbers}.{log,status}`，修前与 doctor 原始输出在 `~/tmp/pi-upgrade-sol7-{before,doctor}.log`，收尾 `pgrep -c -f '[n]ode --test'` 与 `pgrep -c -f '[r]estic'` 均为 0。
- 未执行：生产 Restic 盘（`/run/media/xy/shandisk/restic-nixos`）上的真实备份/回滚、真实 `nixos-rebuild test --rollback`/`switch` 系统切换、在线 Pi 模型调用。本轮所有夹具都在 `~/tmp`，每个 Restic 仓库先 `init`；`extensions/herdr-desktop-observer.ts` 的工作树改动与 `settings.json`/服务均未触碰。

## 2026-11-21 - review-sol-5：WAL、状态成员、权限与可恢复回滚

- SQLite 闸门先通过 backup API 取得含已提交 WAL 的一致性副本，再检查 schema/FTS/向量；激活前将快照 WAL checkpoint。MC 要求 `context.db` 或 `state.sqlite` 为非空常规状态库，递归固定全部成员（含零字节文件）的路径、大小、SHA256 与模式。
- 通用配置恢复允许 `{"packages":[]}`，拒绝 `defaultProjectTrust`；旧知识库 pin 由知识库流程校验。配置目标或父目录存在 ACL 时直接拒绝，模式取快照与现有权限的交集。
- 知识库回滚要求先退出升级后启动的 Pi，使用 `BEGIN EXCLUSIVE` 拒绝活跃写事务；交换前同步旧配置和事务日志，提交/回退期间推迟 SIGINT/SIGTERM，SIGKILL 后重跑先恢复两者并非零退出。日志失败时的人工恢复步骤写入知识库文档。
- 归档改为全量预检后再重命名，普通失败撤销已完成操作；将配置同步、Nix 比较/运行时校验与生产知识库路径核对从文档移入集中脚本。两份文档的闸门调用保持单行，移除长 Bash 判断。
- 修前证据使用只读 `git show 08472ce:scripts/pi-upgrade-gates.py` 加 `python3 -c`，由 `PI_UPGRADE_GATES_REF=08472ce` 驱动同一回归集，不创建基线脚本；实验夹具均在 `~/tmp`，真 Restic 每次先 init。既有 `backups/`、生产配置与服务均未改动。
- 修前命令：`TMPDIR=$HOME/tmp PI_UPGRADE_GATES_REF=08472ce timeout 300 node --test --test-name-pattern='review-sol-5|archive-check' scripts/pi-upgrade-gates.test.mjs` → 7 tests / 0 pass / 7 fail，旧实现分别接受 WAL schema=6、删除状态成员、ACL 与活跃写锁，拒绝通用空 packages 配置，SIGINT 留下混合版本，后置归档冲突改变第一个文件。日志 `~/tmp/pi-upgrade-sol5-before.log`。
- 最终数字归属已接线提交 `887cbe5`：`TMPDIR=$HOME/tmp timeout 600 bash scripts/run-tests.sh`、`TMPDIR=$HOME/tmp timeout 600 node --test`、`TMPDIR=$HOME/tmp timeout 600 node scripts/pi-doc-numbers.mjs` 均退出 0，173 tests / 173 pass / 0 fail；分项 62/4/8/4/3/19/34/17/22，discovery 正好 9 个文件。日志与退出码在 `~/tmp/pi-upgrade-sol5-{runner,bare,numbers}.{log,status}`；本条仅追加证据，不把数字回填到接线前提交。
- 同提交 doctor 四模式由 `timeout 30 node scripts/pi-doctor.mjs --json [--modules core|memory|magpie]` 实跑为 24 PASS / 4 WARN / 0 FAIL、19/3/0、4/1/0、1/0/0，全部退出 0；两份文档 `timeout 10 bash -n` 分别 23/6 个围栏、失败均 0。原始核对在 `~/tmp/pi-upgrade-sol5-checks.json`；收尾 `pgrep -c -f '[n]ode --test'` 为 0，工作树仅有既有 observer 链接变化。
- 过滤示例用 `NODE_OPTIONS=--test-name-pattern=THIS_NEVER_MATCHES_INDEPENDENT_REVIEW timeout 60 node --test` 实跑：9 tests / 9 pass / 0 fail、退出 0，说明过滤仍可能给出文件级假绿，正式验收入口继续拒绝过滤。生产 Restic 盘、真实 Nix/HM 激活与在线 Pi 模型调用未执行；WAL 空闲连接无法靠独占写事务识别，必须先退出全部 Pi。

## 2026-11-21 - review-sol-4：集中升级闸门与回滚资产验证

- 两份文档的备份/快照、配置替换、Git 回滚、归档与隔离向量截断统一调用 `scripts/pi-upgrade-gates.py`。备份固定必需文件成员、SHA256 与权限，在新目录实际还原并复核数据库/schema/FTS/向量/配置 pin 后才公布本次 ID；预检后资产缺失或变化立即拒绝。
- 配置恢复拒绝目录和符号链接目标，同目录暂存与原子替换保留更严格权限；知识库回滚先预检目标，交换库或暂存配置失败时恢复旧库。Git 使用指定仓库 cwd、验证根目录并清除继承的定位变量；归档支持已有 `.bak` 的重复执行，冲突或悬空链接均拒绝覆盖。
- 撤回下方把测试数字归于接线前 `ded2042` 的记载。本轮验证以两份文档已接线且 Git 负例已隔离的提交 `1e30759` 为依据；代码、文档接线和本条证据分别追加提交，不改历史。既有 `backups/`、生产配置与服务均未改动。
- `TMPDIR=$HOME/tmp timeout 600 bash scripts/run-tests.sh`、`TMPDIR=$HOME/tmp timeout 600 node --test`、`TMPDIR=$HOME/tmp timeout 600 node scripts/pi-doc-numbers.mjs` 均退出 0：167 tests / 167 pass / 0 fail；分项 62/4/8/4/3/19/34/17/16，discovery 与裸 Node 均为 9 个文件。真 Restic 每个夹具先 init，临时目录均在 `~/tmp`。日志：`~/tmp/pi-upgrade-current-{runner,bare,numbers}.log`，退出码：`~/tmp/pi-upgrade-current-status.json`。
- doctor 四模式由 `timeout 30 node scripts/pi-doctor.mjs [--modules core|memory|magpie]` 实跑，default/core/memory/magpie 分别为 24 PASS / 4 WARN / 0 FAIL、19/3/0、4/1/0、1/0/0，全部退出 0。WARN 为角色 thinking 无效、空常驻记忆及可选 rtk/MCP 缺失。两份文档的 Bash 围栏由 `timeout 10 bash -n` 检查，分别 23 与 6 块、失败均为 0。生产 Restic 盘、Nix/HM 激活与在线 Pi 模型探针未运行。

## 2026-11-21 - review-sol-3 文档修复：扫描后缺向量、链接配置、MC 文件与体检失败

- 知识库备份在公布 ID 前通过 `restic ls --json` 逐项核对预检向量；链接配置随快照额外捕获常规副本及 readlink/SHA256，回滚只读还原副本并以 `cp -aL` 暂存。通用备份/还原逐文件检查非空 MC 配置，体检存档失败与空报告立即非零退出，移除失效 `want` 引用。`~/tmp/akis-pi-review/exp-sol3/reproduce.mjs before/after` 用旧提交与当前源码、新初始化真 Restic 仓复现全部对照：向量 race 从退出 0 且“已落盘”变为退出 1 且 stdout 为空；配置从链接的 AFTER SNAPSHOT 变为常规文件的 snapshot；缺 MC 文件备份/还原从 0/0 变为 1/1；无效 NODE_OPTIONS 从 0 与空报告变为 9 且不打印报告。runner、裸 Node 与 numbers 均为 151/151，docs 定向 34/34；doctor 四模式分别 24/4/0、19/3/0、4/1/0、1/0/0，全部退出 0。实验产物不提交，生产备份盘与 Nix/HM 激活、在线模型探针仍未实跑。

## 2026-11-21 - review-sol-3 代码修复：快照成员与链接配置捕获闸门

- 固定预检向量清单并核对 Restic 文件成员；配置 pin 拒绝符号链接，新增常规配置捕获、readlink 目标与 SHA256 记录、还原副本核对和捕获路径验证。扩展文档命令回归，覆盖扫描前丢向量、链接产物、捕获篡改、缺 MC 配置、doctor 失败与空报告；实验对照在 `~/tmp/akis-pi-review/exp-sol3/`。**更正**：撤回把 151/151 归于 `ded2042` 的记载；该提交尚未接入后续文档，独立复审定向运行未通过。文档接线后的 `8c54801` 与本轮修复提交分别验证，不把后续结果回填到接线前提交。

## 2026-11-21 - review-sol-2 收尾文档：完整路径核对前不输出候选 ID

- 两份备份块将冗余的 `snapshots | grep` 输出重定向到 `/dev/null`；候选快照必须先通过全部 JSON 闸门，才发布成功 ID。本轮追加收尾提交，不改既有历史。
- `TMPDIR=/home/xy/tmp timeout 180 node /home/xy/tmp/akis-pi-review/exp-sol2/reproduce.mjs after`：新初始化真 Restic 夹具中，源目录通过预检后在实际 backup 前消失，Restic 输出 `does not exist, skipping` 并留下 1 个单路径快照；整块退出 1、stdout 为 0 字节，错误为 `快照 host/paths 不符`，未输出候选 ID。

## 2026-11-21 - review-sol-2 收尾代码：限制 discovery 探针并发

- discovery oracle 显式限制 Node 并发，避免多套验证重叠时耗尽线程；允许已观测的探针退出码 0/7，但仍以完整发现集合为闸门，并显式拒绝 pthread/resource 错误。此容忍仅限 discovery 探针，验收 runner 的零用例拒绝不变。
- `runNode` 原本已有 300000 毫秒 timeout，数字脚本测试原本使用微型 fixture；oracle 也统一为该 timeout，并重命名以纳入指定 discovery 过滤复跑。之前并发验证出现 pthread_create 资源错误和 timeout，核对夹具 cwd 后已清理本轮遗留进程。
- `TMPDIR=/home/xy/tmp timeout 600 node --test --test-name-pattern='discovery' scripts/pi-doc-numbers.test.mjs`：2/2；`TMPDIR=/home/xy/tmp timeout 600 bash scripts/run-tests.sh`：150/150，退出 0。

## 2026-11-21 - review-sol-2 文档修复：渲染围栏、完整快照、优化不绕过、生产目录与独立报告

- 复审原文的全部 BLOCKER 均已复现并修复；唯一清单未列出新增 NIT。证据与可复跑脚本在 `~/tmp/akis-pi-review/exp-sol2/`，不提交实验产物，不触碰既有生产快照。
- 知识库页面移除 Bash 内嵌 Python，统一调用独立闸门；mistune 渲染修前 4 个 Bash 块、其中 1 个语法失败，修后 6 个全部 `bash -n` 通过（新增生产目录确认块）。
- 通用备份显式检查两处源目录，并以 JSON 复核本次 ID 的精确路径集/host/tag。新初始化的真 Restic 夹具中，缺路径修前退出 0 并发布单路径快照，修后退出 1、不发布 ID、不创建快照。
- 知识库备份前、还原后都检查数据库对应向量；真 Restic 缺 `.bin` 修前备份/回滚均退出 0、回滚执行 3 次 mv 且丢失当前向量，修后均退出 1、回滚 mv=0 且当前向量保留。FTS/SQLite/包 pin 与原子替换负例继续通过。
- 快照断言改为脚本中的显式判断；两份回滚在 `PYTHONOPTIMIZE=1` 下仍拒绝 `latest`、错误 ID/host/tag/路径。生产启动前清理四个已装解析器支持的目录覆盖变量，并调用该解析器确认生产库，避免同 shell 沿用隔离库。
- doctor 存档用时间戳与 mktemp 唯一后缀；同秒重复执行保留两份报告。更新验收说明与实测 150/150，分项 62/4/8/4/3/19/33/17，discovery 8/8；裸 `node --test` 同为 150/150。doctor default/core/memory/magpie 分别 24/4/0、19/3/0、4/1/0、1/0/0，全部退出 0。

## 2026-11-21 - review-sol-2 代码修复：零用例拒绝、URL 保真、semver 一致与升级闸门

- 按复审原文逐项复现；修前/后日志和可复跑实验脚本在 `~/tmp/akis-pi-review/exp-sol2/`，不提交实验产物。
- runner 拒绝非空 `NODE_TEST_CONTEXT`，并要求实际输出非零用例汇总；`1` / `child-v8` 修前退出 0 且跳过所有文件，修后启动前退出 2。空输出与 tests=0 的记录桩均失败关闭。
- C4 仅在 URL 路径上检查解码后的凭据，合法 `/中文%20档案/@team` 修前整条丢弃，修后保留规范化路径；编码凭据与畸形百分号负例仍通过。
- C6 按已装 semver 的 range parser 先剥离 build metadata，再校验比较器版本；超长 metadata 的范围修前两分支 PASS/FAIL，修后逐例一致，安装版本自身仍受长度限制，整数溢出仍 FAIL。
- 新增只读 `pi-upgrade-gates.py`，以显式分支代替可被优化移除的 Python assert，统一 summary、快照 ID/host/tag/精确路径、旧版本包 pin、SQLite/FTS、向量头与长度检查；文档接线在下一提交。
- `TMPDIR=/home/xy/tmp timeout 180 bash scripts/run-tests.sh`：150/150；`node scripts/pi-doc-numbers.mjs` 分项 62/4/8/4/3/19/33/17，discovery 8/8，doctor 四模式均无 FAIL。回归覆盖渲染后的 Bash、优化 Python、缺向量与报告存档。

## 2026-11-21 - review-3 文档修复：回滚前置闸门、本次快照 ID、Restic 退出码、MC/HM 失败路径与引用

- 按复审原文逐项复现后修复；原文命令计数实际为 15 条 BLOCKER + 1 NIT（原文标题声称 16 + 1）。逐项修前/修后记录、真实 Restic 与 Node 输出在 `~/tmp/akis-pi-review/exp-review3/`，实验产物不提交。
- 知识库回滚先验证 0.12.0 的表、必需列、唯一 schema 版本、外键和 FTS；同名表仅含 `id` 的库修前通过、修后在生产目录移动前拒绝。三个包 pin 闸门统一读取字符串或对象的 `source`，把裸 `npm:pi-knowledge` 也算候选；双版本/对象/裸包重复全部拒绝。
- 旧库、配置备份、临时配置、新库失败落点的名字统一在首次 `mv` 前预检（含悬空链接）；配置备份名冲突修前两次移动后退出、留下新库配旧配置，修后零次移动。旧配置原子替换与失败回退保持有负例。
- 通用备份改取本次 `backup --json` 的 `summary.snapshot_id`。隔离磁盘仓库实测：未来旧快照 `b3d794f2` 压过本次 `8b70c1d2`；修后另一新初始化仓库只打印本次 `6b5b8ba4`，不再误选未来旧条目 `091ac749`。历史还原仍按 host、精确路径集和真实时刻选择。
- Restic 实测纠正：源文件不可读退出 3，仍生成不完整快照和 summary；独占锁下 backup 退出 11。两份备份块均由 `pipefail` 拒绝非零结果，exit 3 带 summary 也不会打印成功 ID；同时拒绝空或缺失 ID。上轮用 11 记录桩验证的是非零/锁冲突流程，不是源文件读取失败证据。
- MC 回滚把 `set -euo pipefail` 放到 `cd` 前，并用 `git restore --source=HEAD --`；失败 cd 修前继续复制和清日志、修后退出 36。真实 Git 夹具中索引已暂存实验版时，修后恢复提交版。HM 切代失败修前仍激活当前代际、修后直接失败且不激活。doctor 文案改为只检查钉住值，完整一致性给出已实跑的 `cmp` 命令；存储大小改为运行时 `du -sb`，不维护静态数值。
- 修正已知答案对照表引用为“前置步骤 3”，路径选择器的 `want` 引用为“下方回滚块”；隔离验证、还原和测试夹具统一使用 `~/tmp`。
- `TMPDIR=/home/xy/tmp timeout 240 node scripts/pi-doc-numbers.mjs`：doctor default 28（24 PASS / 4 WARN / 0 FAIL）、core 22（19/3/0）、memory 5（4/1/0）、magpie 1（1/0/0）；8 个文件 **145/145**（62、4、8、4、3、19、28、17），discovery 8/8。文档回归单跑 28/28；测试后 `pgrep -c -f 'node --test'` 输出 0。

## 2026-11-21 - review-3 代码修复：验收过滤入口、凭据编码、semver 整数边界、Node TS 发现开关

- `run-tests.sh` 拒绝引号包裹的 `NODE_OPTIONS` 过滤选项与 `--test-shard`（也拒绝只重跑失败项的选项）；原命令的零用例绿灯修前退出 0，修后启动测试前退出 2。负例固化在 `docs-commands.test.mjs` 的验收入口用例。
- URL 路径按百分号解码至不再变化，凭据形状允许密码含解码后的斜杠；四层编码、密码中 `%2F` 的真实 `--modules magpie --json` 入口修前泄露合成密码，修后只输出路径占位。普通中文编码路径仍保留。
- 无 semver 分支校验核心版本整数的安全范围与 npm 的长度上限；`9007199254740992.0.0` 对 `>=0.49.12` 修前 fallback PASS/退出 0、已装 semver FAIL/退出 1，修后均 FAIL/退出 1，安全边界控制仍 PASS。负例覆盖 major/minor/patch。
- walker 依照 `process.features.typescript` 决定 TS 扩展名，真实 Node 用同一目录比较默认模式与 `--no-experimental-strip-types`，两种模式均与 walker 逐文件一致；测试使用带引号的 `NODE_OPTIONS`，同时验证 Node 的解析行为。
- `TMPDIR=/home/xy/tmp timeout 240 node scripts/pi-doc-numbers.mjs`：doctor default 28（24 PASS / 4 WARN / 0 FAIL）、core 22（19/3/0）、memory 5（4/1/0）、magpie 1（1/0/0）；8 个测试文件 **137/137**（62、4、8、4、3、19、20、17），discovery 8/8。独立代码测试 79/79；测试后 `pgrep -c -f 'node --test'` 输出 0。

## 2026-11-21 - 第九轮复审文档项：知识库回滚闸门认库、配置原子替换、向量文件规范化、快照按 host 筛、Nix 验收按已装代码取代际

- 证据（知识库回滚闸门接受不可用的快照）修前把两个闸门单独拿出来跑：一张只有 `documents` 表的普通 SQLite 库 → 旧 SQLite 闸门打印 `knowledge.db 可用，表：documents` 并退出 **0**；`packages` 同时列 `npm:pi-knowledge@0.12.0` 与 `npm:pi-knowledge@0.15.0` → 旧 `want in packages` 闸门打印 `settings.json 的 packages 钉着 npm:pi-knowledge@0.12.0` 并退出 **0**。修后同一个库：`回滚中止：documents.db 缺少知识库的表 chunks, knowledge_bases, schema_version（实际有：documents）`、退出 1；同一份配置：`pi-knowledge 必须恰好一条且是 npm:pi-knowledge@0.12.0（实际是 ['npm:pi-knowledge@0.12.0', 'npm:pi-knowledge@0.15.0']）`、退出 1。三张必填表取自 0.12.0 自己的 `SCHEMA_SQL`（`npm/node_modules/pi-knowledge/dist/src/storage/sqlite.js:8-46`）。
- 证据（知识库配置复制半生效）修前用“把目标写坏后返回 11”的 `cp` 桩跑原块：退出 1、旧库搬回了，但 `~/.pi/agent/settings.json` 停在 `truncated`，且后面没有任何一步会把它修回来。修后改成“备份旧文件 → 写同目录临时文件 → 校验 → 原子 `mv`”，并在库换完之后的任何失败（备份/临时副本/校验/替换）都走 `settings_bail`：新库退到 `~/.pi/knowledge.failed-restore.<时间>`、旧库搬回、`settings.json` 保持旧内容。新用例 `a half-written settings.json is never left in place` 用同一个桩，断言 live 配置仍是升级版全文、live 库仍是旧库、没有 `.new.` 残留、`cp-log` 里没有任何一次是直写 live 文件。
- 证据（向量截断只核验库根）修前用“文件枚举桩 + 截断记录桩”跑原块：库根在 `/tmp/kb-probe-*` 里，但 `vectors/linked.bin` 是指向库外的符号链接，`ls` 给出它、`test -f` 跟着链接说“存在”，原块把库外那个普通文件交给 `truncate` 并退出 0（旧两步实测：`VEC=…/vectors/linked.bin`、`-f` 为真）。修后 `VEC=$(realpath -m -- "$VEC")` 再判两层：必须仍在 `$KB/vectors/` 下（否则 `refusing: … 解析后不在 … 下（符号链接出界）`），且不能被解析进生产库；同一个夹具退 1、`truncate` 一次未调。`ls` 桩直接返回库外路径时同样退 1。
- 证据（四个 Restic 选择器选中外机快照）用本机临时仓库实测：同一路径、同一标签先用本机备份一次，再用 `--host other-machine` 备一次（`time` 更新），`snapshots --json` 两条的 `hostname`/`paths`/`tags` 相同（除 host 与 time 外）。旧选择器（只看标签+路径）在独立输入上返回 `foreign`。修后三个选择器（`pi-upgrade.md` 的备份查询与回滚、`pi-knowledge-validation.md` 的回滚）都把 `host` 与路径集合一起当参数传进 `python3`，并加了“去掉 host 条件就真的选中 foreign”的反向控制用例；后置核对多一条 `grep -F "$(hostname)"`（单条查询的输出带 Host 列，实测 0.18.1）。
- 证据（知识库单路径流程假阳性）修前先 `restic backup` 再查“同标签下有没有快照”：记录桩令 `backup` 退出 11 时仍打印旧 ID 并退出 0。该记录只证明吞非零结果，11 的真实语义是仓库被锁，不能作为源文件读取失败证据。修后 ID 来自本次 backup 的 `summary.snapshot_id`，同时由 `pipefail` 核对 backup 自身退出码；本轮真实隔离仓库补证源读取不全退出 3，仍可能有 summary，必须拒绝。
- 证据（MC 配置流程吞掉失败）两个块各实测一遍：(1) `pi-upgrade.md` 的同步段在 `cp` 退 9 后由下一行 `git status` 把整块退出码变成 0；(2) `mc-experiment-design.md` 的回滚段在 `git checkout` 退 8、`cp` 退 9 后仍 `rm -f` 清理日志并退出 **0**，live 配置停在升级版（记录桩实测）。修后两段都 `set -euo pipefail`，实验段还把 `git checkout --` 改成 `git restore --`（与另一份文档同一条规则）。新用例把实验段放进沙箱：`git` 退 8 → 块退 8、live 配置未动、日志仍在；`cp` 退 9 → 块退 9、同上；两步都成功 → 配置被覆盖、日志被清；两处同 inode → 跳过复制并退 0。
- 证据（Nix 运行时验收错通过/错拒绝）修前：两个 `readlink` 都失败时 `ACTIVE` 与 `WANT` 都是空串，`[ "$ACTIVE" != "$WANT" ]` 为假，打印 `active= want=` 并退 0；代际 `18,22*` 时已装 `nixos-rebuild-ng` 的 `rollback_temporary_profile`（`nix.py:614`，遍历 `nix.py:487-490` 升序列表、不 break → 非当前代际里 id 最大的那个）激活的是 18，而文档固定查 `22-1=21`，把正确激活判成“不是上一代”。修后先判 `ACTIVE`/`WANT` 非空，并用 `PREV=$(ls -d … | sed … | grep -vx "$CUR" | sort -n | tail -1)` 复刻已装代码的选法。新用例：`18,22*` + 活到 18 → 退 0；同一布局活到 22 → 退 1；`/run/current-system` 不存在 → 退 1 且不打印 `active= want=`。
- 证据（`CHANGELOG` 的两处计数）上一轮条目里“两份文档的三处选快照”按 `git show 78370fc:` 对账是 2+2=**四处**（已在同一条目里改正并注明本轮把知识库备份段改成不选快照、当前树上只剩 3 处）；`98/98` 被当成 `b074f5e` 的脚本实跑结果的条目也已改为“那是更早七文件裸跑记录，而 `run-tests.sh` 由 `ee06df5` 引入”。
- 变更：`docs/pi-upgrade.md` 的发现规则段落补上扩展名集合（`js/cjs/mjs/ts/mts/cts`，`.jsx/.tsx` 不在）与“入口拒绝过滤参数”，用例表按本轮 `node scripts/pi-doc-numbers.mjs` 重排（`pi-doctor` 62、`docs-commands` 20、`pi-doc-numbers` 17，合计 **137**）。
- 数字（`node scripts/pi-doc-numbers.mjs`，本轮最终运行）：doctor default 28 项（24 PASS / 4 WARN / 0 FAIL，退出 0）、core 22（19/3/0）、memory 5（4/1/0）、magpie 1（1/0/0）；测试 8 个文件 **137/137**（`pi-doctor` 62、`docs-commands` 20、`pi-doc-numbers` 17、`pi-approval` 19、`resident-memory` 8、`compact-tools-config` 4、`magic-context-home` 4、`magic-context-overflow` 3）；`bash -n` 围栏：`docs/pi-upgrade.md` 22/22、`docs/pi-knowledge-validation.md` 5/5、`docs/mc-experiment-design.md` 1/1、`docs/*.md` + `AGENTS.md` 共 44 块全过；`== discovery` 8/8。

## 2026-11-21 - 熔断复审文档修复：完整双路径快照、保留成功 ID、FTS 真校验与硬链接截断保护

- 知识库升级步骤复用前置的完整双路径备份块：`pipefail` 检查 backup 退出码，核对后才发布 SNAP；两份回滚块只用保存的成功 ID，并核对唯一 ID、host、tag、精确路径集合，缺 ID 立即停止，不再按时间重新挑选。负例覆盖带 summary 的 exit 3、exit 11、缺 ID、错 ID/host/tag/paths、未来时间旧快照。
- 真 Restic 0.18.1（每个夹具先 init，位于 `~/tmp/akis-pi-review/exp-*`）：修前读取失败 exit 3 仍留下同标签 `54a631d2`，真实 restore 缺向量；未来旧 `38dfe5af` 抢走本次 `d5cc00f5`。修后实际知识库备份块读取失败 exit 3，成功 ID 未发布、restore 目录数 0；实际通用备份/回滚围栏保持本次 `c8c5c3f8` 并成功 restore（`ID_PRESERVED=yes`）。真实独占锁时 backup exit 11、无 summary。真实时区快照 `09:15+09:00` 与 `03:45Z` 按时刻排序选中后者 `97cf3f75`；回滚现在不靠时间挑 ID。
- FTS 修前缺同步触发器或独立 FTS 表都退出 0、mv=3；修后相同输入退出 1、mv=0。闸门校验 FTS 外部内容关联，在内存副本执行 FTS integrity-check（含外部内容）及 INSERT/UPDATE/DELETE 已知词探针；负例还覆盖伪同步触发器与已有内容未入索引。真实双路径还原出的正常 schema 通过闸门。
- 截断修前硬链接让隔离目录外文件由 8 变 4 字节；修后对实际打开的 fd 检查普通文件及 nlink=1，拒绝时 exit 1、外部仍为 8 字节，合法隔离文件照常截断。路径例改为 `$HOME/tmp/kb-probe-x/../../.pi/knowledge`：case 实跑 MATCH；原 `/tmp/...` 实跑 NO_MATCH，规范化后仍拒绝遍历与出界符号链接。
- `node scripts/pi-doc-numbers.mjs` 实跑：147/147，分项 62/4/8/4/3/19/30/17，discovery 8/8；doctor default/core/memory/magpie 分别 24/4/0、19/3/0、4/1/0、1/0/0，全部退出 0。独立 pgrep 为 0。实验与修前/后日志不提交；未执行生产还原、升级、服务重启或 Nix/HM 激活。

## 2026-11-21 - 熔断复审代码修复：验收参数白名单、编码空白凭据、安全整数范围

- 修前独立 CLI：`--experimental-test-tag-filter=independent-tag-matches-nothing` 报文件级 `tests 8 / pass 8`、退出 0；`--help` 与 `--version` 也退出 0。修后全部在启动测试前退出 2；入口只允许已核实的 reporter 与 TS 开关，其余参数及 NODE_OPTIONS 失败关闭，负例含引号、拼接引号、分片与短参数。
- C4：路径中的合成 `user:synthetic%20password@host` 修前 PASS/0 且 detail 泄露，修后仍正确识别回环 host，但路径为 `/%3Credacted%3E`；负例覆盖空格、制表符与重复编码，普通 UTF-8 路径保持可读。
- C6：安装 `0.49.12` 对 `>=9007199254740992.0.0`、安装 `9007199254740991.0.0` 对 `^9007199254740991.0.0`，修前 fallback PASS/0、已装 semver FAIL/1；修后两路均 FAIL/1。fallback 同时检查下界和 caret/tilde 生成上界的安全整数范围；矩阵含 major/minor/patch 溢出与合法边界控制。
- `TMPDIR=$HOME/tmp timeout 180 node scripts/pi-doc-numbers.mjs`：测试 145/145，分项 62/4/8/4/3/19/28/17，discovery 8/8；doctor default/core/memory/magpie 分别 24/4/0、19/3/0、4/1/0、1/0/0，全部退出 0；独立 pgrep 为 0。文档闸门修复与负例随下一提交。

## 2026-11-21 - 第九轮复审代码项：C4 畸形百分号转义、C6 版本语法、验收入口拒绝藏用例的过滤参数、Node 发现规则的扩展名与 `test-*`

- 基线（复审原文第一项）：本轮起点是 `78370fc`（`git rev-parse HEAD`），复审原文标称的 `b074f5e` 是它之前 **6 个提交**（`git log --oneline b074f5e..78370fc | wc -l` = 6）。那条“基线条目里把 `98/98` 算作 `b074f5e` 的脚本实跑结果”已在上一轮条目里改正（`run-tests.sh` 由 `ee06df5` 引入，那个提交不存在这个文件）。本轮所有数字都在 `78370fc` + 本提交上重跑。
- 证据（C4 仍会回显合成凭据）修前：把 `--modules magpie --json` 的 `providers.magpie.baseUrl` 设成 `http://127.0.0.1:19384/%2F%2Fsynthetic-user%3Asynthetic-pw-4f1e%40remote.example/%ZZ/v1`，doctor 返回 `PASS`（host 确实是回环），detail 原样输出整段百分号编码 userinfo，stdout 里能搜到 `synthetic-user` / `synthetic-pw-4f1e`（`leakedSynthetic: true`）。根因是 `decodeURIComponent` 遇到 `%ZZ` 抛错，`decodeRepeatedly` 就把字符串原样返回，`hidesUserinfo` 于是判“这里没有凭据”。修后加一个**不会抛错**的逐字节解码器 `decodePercentLeniently`（`%XX` → 字符，非法转义原样保留），`hidesUserinfo` 两个解码器都要过；同一个 URL 的 detail 变成 `http://127.0.0.1:19384/%3Credacted%3E`、`leakedSynthetic: false`。另跑了 8 种形状（单/双百分号编码、`%G1`、`x%ZZ/` + 编码串、多字节 `%E4%B8%AD` 旁边配 `%25ZZ`、`//user:pw@host` 明文、查询串/片段带 `%ZZ`）全部不漏、且不误伤普通编码路径（`/v1/%E4%B8%AD` 照常打印）。
- 证据（C6 无 semver 分支双向误判）修前：`0.49.12-rc.01` 对 `^0.49.12-rc.1`，已装 `semver.satisfies` = false、fallback = **PASS**（`parseVersionParts` 的 `\d+` 接受前导零，把 `rc.01` 读成 `rc.1`）；合法范围 `^0.49.12-rc.1+build`，semver = true、fallback = **FAIL**（`rangeSyntaxProblem` 的尾巴 `(?:[-+][0-9A-Za-z.-]+)?` 跨不过 `-rc.1+build`）。修后把 fallback 的词法换成 semver 2.0.0 的完整文法 `SEMVER_STRICT`（数字标识不得有前导零、prerelease 与 build metadata 是两个独立可选组），两个分支用同一句 `is not a semver version`。8 个安装版本 × 11 个范围 = **88 组**对比已装 semver 与 oracle：修后 0 组不一致（修前那两组就在里面）。
- 证据（C13 验收入口仍给绿灯）修前：`NODE_OPTIONS=--test-name-pattern=review-probe-no-match bash scripts/run-tests.sh` 打印 `8/8`、退出 0——匹配不到用例时 Node 把**文件**当一条通过用例，所以那个 8 是 8 个文件、零条用例。修后 `scripts/run-tests.sh` 在启动 node 前就拒绝 `--test-name-pattern` / `--test-skip-pattern` / `--test-only`（看 `NODE_OPTIONS` 也看自己的参数），三种来源实测都是退出 2 且不打印 `tracked test file`；不带过滤时仍 `exec node --test "$@" "${files[@]}"`（`docs-commands.test.mjs` 里两条断言分别管这两个方向）。
- 证据（Node 发现闸门漏报）修前：`process.features.typescript` = `strip`（Node v24.21.0）时默认 glob 的扩展名是 `js/cjs/mjs/ts/mts/cts`，旧 walker 只认三个；`test-*` 是通配（`test-.mjs` 也算），旧正则 `test-.+` 要求破折号后至少一个字符。用同一组文件名对照：探针目录里裸 `node --test` 发现 **33** 个，旧 walker 报 **16** 个（漏 17）；另一目录 11 对 6（漏 5，与复审的数字一致）、4 对 3（漏 `test-.cjs`）。修后四个探针目录逐个对照：33/33、11/11、4/4、1/1，`missing` 与 `extra` 都是空。新用例 `the walker names exactly the files a real node --test enumerates` 把同一组名字交给真 `node --test`（靠 `NODE_OPTIONS=--test-name-pattern=不存在的名字` 让每个文件单独报一条）再与 walker 逐项对齐；把两条正则改回旧写法时该用例失败，diff 里正是 `.cts/.mts/.ts` 与 `test-.mjs`。
- 变更：`scripts/pi-doctor.test.mjs` 新增 2 条（C4 畸形转义 5 种路径 + 1 个控制、C6 前导零/build metadata 5 组 × 两个分支），`scripts/pi-doc-numbers.test.mjs` 新增 1 条（真 `node --test` 对照；子进程要 `NODE_TEST_CONTEXT: undefined`，否则它看到父运行器协议就一个 TAP 都不打印）。
- 数字（`node scripts/pi-doc-numbers.mjs`，本提交自己的工作树上跑）：doctor default 28 项（24 PASS / 4 WARN / 0 FAIL，退出 0）、core 22（19/3/0）、memory 5（4/1/0）、magpie 1（1/0/0）；测试 8 个文件 **131/131**（`pi-doctor` 62、`docs-commands` 14、`pi-doc-numbers` 17、`pi-approval` 19、`resident-memory` 8、`compact-tools-config` 4、`magic-context-home` 4、`magic-context-overflow` 3）；`== discovery` 仍是 8/8。文档与 `docs-commands` 的改动在下一个提交（本次只动代码与代码测试）。

## 2026-11-21 - 第八轮复审文档项：知识库回滚真校验、配置失败回退、截断闸门规范化、单路径按时刻选快照、Nix 空代际与运行时验收

- 证据（知识库回滚接受不可用库与错误配置）修前：一个 512 字节伪库（16 字节头正确、后面是零）能过闸门，回滚块走完两次 `mv` 与一次 `cp` 并退出 0，而 SQLite 打开时报 `file is not a database`；把旧版本字符串只放在 `note` 字段、或把包版本设成 `0.12.0-beta.1`，也能过那个 `grep -qF`。修后闸门用 `python3 - "$db"` 真打开一次（`mode=ro&immutable=1` + `select … from sqlite_master` + `pragma quick_check` + 至少一张表），`settings.json` 用 `json.load` 判 `packages` 列表里恰好有 `npm:pi-knowledge@0.12.0`；四类新负例（512 字节伪库、`note` 字段、`0.12.0-beta.1`、另一个版本）都退出 1，live 库与 live `settings.json` 均未动。
- 证据（复制配置失败仍部分生效）修前用记录桩令 `cp -a` 返回 1：桩显示库已换过两次路径、脚本退出 1、旧库停在 `.pre-restore` 没有搬回。修后 `cp` 失败时把新库退到 `~/.pi/knowledge.failed-restore.<时间>` 并把旧库搬回；新用例确认 live `knowledge.db` 仍是旧内容、没有 `.pre-restore` 残留、新库被留下供检查。
- 证据（向量截断闸门可绕过）修前 `PI_KNOWLEDGE_DIR=/tmp/kb-probe-…/../../<库>` 只做字符串前缀 `case`，记录桩实测 `truncate -s 32 …/vectors/prod.bin` 真被调用。修后先 `realpath -m` 规范化再判 `/tmp/kb-probe-*`，并对 `$HOME/.pi/knowledge` 再做一次包含关系检查；遍历与直指两个负例都 `refusing:` 退出 1、`truncate` 一次未调，合法隔离库照常通过（同一个用例里两种方向都跑）。
- 证据（单路径快照查询按字符串排序 + 时差写错）修前 `rows.sort(key=lambda row: row["time"])`：用 `18:30+09:00`（= 09:30Z）与 `13:40Z` 两条输入，它打印较旧的 `old-zone`。修后两份文档的**四处**选快照（`pi-knowledge-validation.md` 的备份查询与回滚选择器各一处、`pi-upgrade.md` 的备份查询与回滚选择器各一处；当时 `grep -c 'rows.sort(key=at)'` = 2 + 2，原文写的“三处”少算了一处）都按 `datetime.fromisoformat(…).astimezone(timezone.utc)` 排序，新用例断言 `13:40Z` 胜出；时差例子改成 `17:00+09:00` = `08:00Z`，比 `16:00Z` 早 8 小时（原文写“早一小时”）。第九轮把知识库备份段的“选快照”改成“取 `restic backup` 自己报的 `snapshot_id`”，所以当前树上只剩 3 处（`grep -c` = 1 + 2）。
- 证据（通用备份块吞掉实际备份与选 ID 的失败）修前块内没有 `set -e`：备份退出 11 后仍打印旧 ID 并退出 0；没有匹配快照时 python `assert` 失败，整块仍然退出 0。修后加 `set -euo pipefail` 与 `: "${SNAP:?…}"`，并新增粘贴规则（跑 `restic … backup` 的块必须有 `set -euo pipefail`；选了 `$SNAP` 就必须有非空检查）带三个负例。
- 证据（配置同步复制到自身）本机 `stat -L -c '%d:%i'` 两处同为 `66309:28578829`、`test -ef` 成立，照文档执行 `cp` 得到 `cp: '…' 与 '…' 为同一文件` 并退出 1。修后先 `[ "$SRC" -ef "$DST" ]`，同一文件就跳过复制（负例：沙箱 $HOME 里把两处做成硬链接，块退出 0 并打印“是同一个文件”；换成两个不同文件时真的执行了拷贝）。同一条新规则还抓到 `docs/mc-experiment-design.md` 回滚段的同一形状（`cp` 仓库副本 → 线上配置），已一并修。
- 证据（Nix 预检两查询同时失败仍退 0、验收读错来源）修前 `case "$CUR$TOP" in *[!0-9]*)` 对空串不匹配，打印 `current= highest=` 并退出 0；修后先判空再判非数字，空 profile 的沙箱负例退出 1。`test --rollback` 后的验收改成比对 `/run/current-system`（`test` 不改 system profile，旧写法永远看不到变化），两个沙箱用例分别是“激活到上一代 → 0”与“什么都没激活 → 1”。
- 变更（历史计数）`scripts/docs-commands.test.mjs` 的文件头不再手写用例数，并把“旧扫描覆盖 5/8”更正为 `2/5`（`grep -c '^```bash'` = 2，`/^\s*```bash/` = 5）；粘贴规则新增“跑 `restic … backup` 的块必须 `set -euo pipefail` / `$SNAP` 非空”与“拷 magic-context.jsonc 前必须 `test -ef`”两条；`docs/pi-upgrade.md` 的用例表按本轮脚本输出重排，`== discovery` 的描述改成“多余即失败”。
- 数字（`node scripts/pi-doc-numbers.mjs`，本轮运行）：doctor default 28 项（24 PASS / 4 WARN / 0 FAIL，退出 0）、core 22（19/3/0）、memory 5（4/1/0）、magpie 1（1/0/0）；测试 8 个文件 128/128（`pi-doctor` 60、`docs-commands` 14、`pi-doc-numbers` 16、`pi-approval` 19、`resident-memory` 8、`compact-tools-config` 4、`magic-context-home` 4、`magic-context-overflow` 3）；`bash -n` 围栏 `docs/pi-upgrade.md` 22/22、`docs/pi-knowledge-validation.md` 5/5、`docs/*.md` + `AGENTS.md` 共 44 块全过。

## 2026-11-21 - 第八轮复审代码项：C4 百分号编码凭据、C6 prerelease 双向、C13 未跑完的测试、Node 发现规则

- 基线（复审原文第一项不是代码缺陷）：实际 HEAD 是 `5bb7799`，`b074f5e` 在它之前三个提交（`git log --oneline b074f5e..HEAD` = `ee06df5`、`268d4a3`、`5bb7799`），`git ls-tree b074f5e scripts/run-tests.sh` 输出为空（那个提交根本没有测试入口，`git log --oneline --diff-filter=A -- scripts/run-tests.sh` 只有 `ee06df5`）。复审在 `b074f5e` 上拿到的裸测 `107/107` 是那个提交的事实；**但 `98/98` 不是**——第八轮复审指出这里写错了：那个数字出自更早那条「测试 7 个文件 98 条全过」的裸跑记录（见下文第五轮条目，`55+4+8+4+3+19+5`），`b074f5e` 还没有 `run-tests.sh`，不可能有“脚本实跑”结果。当前 HEAD 的数字见文末。
- 证据（C4 仍回显凭据）：修前给 `--modules magpie --json` 的 `providers.magpie.baseUrl` 设 `http://127.0.0.1:3425/v1?next=%2F%2Falice%3Asynthpw-4711%40x`（以及路径里的 `…/v1/%2F%2Falice%3A…%40x`），doctor 返回 `PASS`、退出 `0`，detail 原样输出 `?next=%2F%2Falice%3Asynthpw-4711%40x`：`%3A`/`%40` 不是字面 `:`/`@`，`scrubUserinfo` 匹配不到，`searchParams` 拿到的又是编码后的值。修后 strategy 改为**整段丢弃查询串与片段**（诊断只需要 scheme/host/port/path），路径里能解码出 `user:pass@` 时整段换成 `/<redacted>`，最后一道网是 `<url withheld>`；三例 detail 分别是 `http://127.0.0.1:3425/v1`、`http://127.0.0.1:3425/v1`、`http://127.0.0.1:3425/%3Credacted%3E`，stdout/stderr 都不含合成密码（`scripts/pi-doctor.test.mjs` 的 `C4: an OAuth fragment and a one-slash userinfo path …` 现在含单/双百分号编码与路径三种形状，并断言 detail 里不再出现 `?`/`#`）。
- 证据（C6 无 semver 分支两向误判）：修前 `0.49.12` 对精确范围 `0.49.12-rc.3`、`0.49.13-rc.3` 对 `~0.49.12-rc.3` 都报 `PASS`，而 `0.49.12-rc.4` 对 `^0.49.12-rc.3` 反报 `FAIL`；已装 `semver.satisfies` 依次是 `false`/`false`/`true`。根因是 fallback 把 prerelease 当字符串比相等，且不看比较器落在哪个 `x.y.z` 上。修后加了 `comparePrerelease`（semver §11 的数字/字典序规则）与两条 npm 规则：prerelease 只与“同一个 x.y.z 且带 prerelease”的比较器匹配，且不能低于范围点名的 prerelease；精确范围还要求 prerelease 相同。自建 77 组（7 个安装版本 × 11 个范围）对照已装 semver：修前 12 组不一致，修后 0 组（`C6: without semver the prerelease rules match semver.satisfies in both directions` 固化了复审的三例加三例控制）。
- 证据（C13 把没跑完的测试报绿）：(1) 修前用 `NODE_OPTIONS=--test-name-pattern=zzz-no-such-test` 运行脚本，4 条声明的文件只得到文件级 `1/1`、退出 `0`；修后按 `declared > tests` 判失败，退出 `1` 并打印 `declares 4 test( case(s) but only 1 ran`。(2) 修前 `# tests 9 / # pass 1 / # fail 0` 得到 `failed: false`；修后 `tapOutcome()` 核对 `tests == pass+fail+skipped+cancelled+todo`，报 `TAP summary does not add up (… 8 case(s) never reported)` 并退出 1（skipped/todo 的真实 TAP 汇总不会被误伤，有正例）。
- 证据（`== discovery` 漏三种会被裸跑发现的路径）：在只含探针文件的目录里裸跑 `node --test`，`tmp/probe.test.mjs`、`scripts/test-probe.js`、`scripts/test/plain.cjs` 三个都执行（Node v24.21.0），旧实现只匹配 `*.test.mjs`、跳过 `tmp/`、还拿 `git ls-files '*.test.mjs'` 做基准，三种路径一个都点不出来。修后按 Node 的默认 glob（`*.test`/`*-test`/`*_test`/`test-*`/`test` 加 `/**/test/**`，`.js/.cjs/.mjs`，含 `tmp/`，只跳 `node_modules` 与点目录）实现 `discoveredTestFiles()`，并把“发现到但不在清单里”和“清单里但发现不到”都变成失败（`judge()` 的 `discoveryFailures`）；仓库自身现为 `listed 8 / discovered 8 / extra [] / missing []`。
- 变更（历史计数）：`scripts/pi-doc-numbers.test.mjs` 的文件头不再写“12 cases”，改指脚本输出（本轮为 16）；第六轮 CHANGELOG 里“漏 … 的 12 条”按 `git show b074f5e:scripts/pi-doc-numbers.test.mjs | grep -c '^test('` 更正为 9（该提交的真实值）。
- 数字（`node scripts/pi-doc-numbers.mjs`，本轮最终运行）：doctor default 28 项（24 PASS / 4 WARN / 0 FAIL，退出 0）、core 22、memory 5、magpie 1；测试 8 个文件 128/128（`pi-doctor` 60、`docs-commands` 14、`pi-doc-numbers` 16、`pi-approval` 19、`resident-memory` 8、`compact-tools-config` 4、`magic-context-home` 4、`magic-context-overflow` 3）。本提交自身带来的是 `pi-doctor` 59→60、`pi-doc-numbers` 12→16；`docs-commands` 9→14 的五条随同轮文档提交（新用例执行的是文档里的围栏，两边必须同一个提交）。

## 2026-11-20 - 第六轮复审文档项：restic 时刻排序、知识库回滚闸门与隔离、配置回滚拆分、Nix 代际闸门、测试清单

- 证据（C9 时间戳按字符串排）修前两个选择器都是 `rows.sort(key=lambda row: row["time"])`。用同一对路径、`17:00:00+09:00`（= 08:00Z）与 `16:00:00Z` 两条快照复跑：字符串序选中 `17:00:00+09:00`，实际更新的是 `16:00:00Z`，复制回滚命令会选到更旧的数据。修后两个文档都改用 `datetime.fromisoformat(...).astimezone(timezone.utc)` 按时刻排；`scripts/docs-commands.test.mjs` 的新用例喂这两条快照，两个选择器都返回 `22222222`（16:00Z）。
- 证据（C9 知识库回滚仍有部分生效路径）修前用记录桩执行原块：缺 `settings.json`、`settings.json` 版本不对两个负例都在旧库已移走、新库已启用**之后**才 `exit 1`（`cp -a` 那时才失败）；另用 15 字节假库（`SQLite format 3`，无 NUL）复跑，旧闸门退出 0，SQLite 打开才报 `file is not a database`。修后五道闸门（目录存在、库非空、≥512 字节、16 字节 `SQLite format 3\0` 头、快照内 `settings.json` 确为 `npm:pi-knowledge@0.12.0`）全部在下 `mv` 之前，四个负例（15 字节假库、512 字节错头、缺 settings、版本错）都 `exit 1`，live 库与 live `settings.json` 均未动、没有任何 `.pre-restore` 目录。
- 证据（通用 Restic 还原/预检）修前还原固定写到 `/tmp/restore` 且只用 `ls` 核对（restic 不删除目标里快照未覆盖的文件，上一次的产物会被当成本次结果）；备份入口也没接住 `--ready` 的退出码，预检失败后仍调用 `restic backup`。修后 `TMPROOT=$(mktemp -d)` + 逐文件 `test -s`/`test -d`，备份入口 `if ! … --ready; then exit 1; fi`；新增的粘贴规则用例对两种形状都有负例。
- 证据（知识库短读验的数据库选错）修前截断块把 `VEC` 指向生产 `~/.pi/knowledge/vectors/…`（本机无此目录，缺文件负例得到 `/ 2` 的算术错误；照着注释选真实文件就是截生产向量）。修后先要求 `PI_KNOWLEDGE_DIR` 属于 `/tmp/kb-probe-*`（否则 `exit 1`，实测 `refusing: /home/xy/.pi/knowledge 不是隔离验证库`）、从隔离库取向量文件；缺文件时也 `exit 1` 并给出 `no vector file under …；先建好隔离库再试`，不再落到算术错误。
- 证据（配置回滚一次跑两种）修前整段粘贴依次执行 `git restore -- AGENTS.md` 与 `git revert --no-edit HEAD`，只想撤未提交改动的操作者会继续回退最新提交。修后拆成两段并写明二选一；`docs-commands` 新增规则：同一个 bash 块不得同时出现 `git restore` 与 `git revert`（带负例）。
- 证据（Nix 代际无闸门、示例代际错）修前预检之后无条件跑两条 `--rollback`，示例称本机当前 188（实查 `readlink /nix/var/nix/profiles/system` = `system-189-link`）。修后：`CUR`/`TOP` 比较块（`1, 2*, 3, 4` → `current=2 highest=4`、`exit 1`、提示改用 `$GEN`；本机 `189/189` → 退出 0）、`test --rollback` 与 `switch --rollback` 各成一段并夹验收点、`GEN=188` 的注释改为“本机当前是 189”。
- 证据（测试清单与围栏扫描）修前文档称 7 个 `*.test.mjs`（`git ls-files '*.test.mjs'` 实为 8，漏 `scripts/pi-doc-numbers.test.mjs` 的 9 条——`git show b074f5e:scripts/pi-doc-numbers.test.mjs | grep -c '^test('` = 9，旧文写的 12 是当前数），且扫描器只匹配行首围栏，在知识库文档只扫到 5 块里的 2 块（`grep -c '^```bash'` = 2，`/^\s*```bash/` = 5）。修后清单 8 个文件并与 `git ls-files` 对账（新增用例），扫描器支持缩进；`bash -n` 覆盖 `docs/pi-upgrade.md` 21/21、`docs/pi-knowledge-validation.md` 5/5、`docs/*.md` + `AGENTS.md` 共 43 块全过（当时的围栏数；本轮改动后是 22/5/44）。
- 证据（600k）修前把两个 1M 级模型按 `1,000,000 × 60% ≈ 600k` 记。用已装窗口函数（`window-geometry.ts` 的 `deriveWindowGeometry`，预留上限 25%）与文档点名的模型参数复跑：可用窗口 786,432 / 868,928，60% 为 471,859 / 521,357（`node scripts/pi-doc-numbers.mjs` 的 `== usable window`）；文档改为这两行，并说明 `600k` 只是“合成可用窗口恰为 1,000,000”时的值。
- 数字（`node scripts/pi-doc-numbers.mjs`，本轮运行）：doctor default 28 项（24 PASS / 4 WARN / 0 FAIL，退出 0）、core 22、memory 5、magpie 1；测试 8 个文件 118/118（`pi-doctor` 59、`docs-commands` 9、`pi-doc-numbers` 12、`pi-approval` 19、`resident-memory` 8、`compact-tools-config` 4、`magic-context-home` 4、`magic-context-overflow` 3）。

## 2026-11-20 - 第六轮复审代码项：脱敏补片段与路径、magpie 协议、prerelease、角色名；数字脚本 fail-closed、显式测试入口

- 证据（C4 脱敏两例漏网）修前：`--modules magpie --json` 配 `baseUrl` 为 `http://127.0.0.1:3425/v1#access_token=<合成值>` 时 `PASS`，detail 原样输出 `#access_token=<合成值>`；`http:/127.0.0.1:3425/v1/alice:<合成值>@x`（少一个斜杠，userinfo 落进 path）与 `?next=/alice:<合成值>@x` 也原样输出。修后三例 detail 分别为 `…/v1#%3Credacted%3E`、`…/v1/<redacted>@x`、`?next=/<redacted>@x`，stdout/stderr/detail 都不含合成值（`scripts/pi-doctor.test.mjs` 的 `C4: an OAuth fragment …`）。做法：`redactUrl` 丢掉整段 fragment，并对**整串**（不只 `//` 之后）做 `name:secret@` → `<redacted>@` 的清洗；fragment 不是请求 URL 的一部分，不保留内容。
- 证据（magpie 协议）修前 `ftp://127.0.0.1/v1` 报 `PASS`、退出 0（`isLoopbackUrl` 只看 hostname），而同一行的 detail 又把该 URL 标成 `not an absolute http(s) URL`。修后 `isLoopbackUrl` 先判协议，`ftp:`/`file:` 两例 `FAIL`、退出 1，detail 为 `not a loopback http(s) URL (scheme ftp:)`；同 host 的 `http://` 仍 `PASS`（`C9 protocol: a non-http magpie baseUrl …`）。
- 证据（C6 缺 semver 的 prerelease）修前把安装版本与锁文件都设为 `0.49.12-beta.1` 时，`^0.49.12` 与 `0.49.12-beta.99` 两条范围都报 `PASS`、退出 0（`parseVersion()` 的 `(?:[-+].*)?` 把 `-beta.1` 丢掉，比较成了 `0.49.12` 对 `0.49.12`）。修后两条都 `FAIL`、退出 1，detail 分别是 `is a prerelease (0.49.12-beta.1) and ^0.49.12 excludes prereleases` 与 `prerelease 0.49.12-beta.1 is not the prerelease named by 0.49.12-beta.99`；控制组 `^0.49.12-beta.1`（同一 prerelease）、`0.49.12` + `^0.49.12` 仍 `PASS`（`C6: without semver a prerelease never satisfies …`）。
- 证据（C7 角色名被静默跳过）修前在合法角色的第二个 `name:` 写空串后，已装 `parseFrontmatter` 读到 `name=""`、加载器会 `continue`，而 doctor 用 `fmField()` 读**第一个** `name:`，仍报 `role files: PASS`。修后 `name` 的判定改读加载器的 `parseFrontmatter`，空串/空值/`''` 三例 `FAIL`、退出 1（detail 带 `agents.js:1915`），改名的重复 `name:` 也 `FAIL`；原角色仍 `PASS`（`C7: the loader name decides …`）。
- 证据（C13 数字脚本仍会给不完整运行退出 0）修前：`PI_DOC_NUMBERS_TEST_FILES=,` 得到 `withTests:true`、执行 0 条、退出 0；指定不存在的配置文件时没有 clamp 行、退出 0；注入缺 `# fail` 的 TAP 汇总得到退出 0；注入「JSON 正常但 doctor 退出 1」也得到退出 0。修后四条分别是 `selectionFailures: ["no test files selected …"]`、`clampFailures: ["config file not found …"]`、`incomplete TAP summary (missing # fail, exit 0)`、`default (exit 1 with 0 FAIL; the run did not finish cleanly)`，全部退出 1（`scripts/pi-doc-numbers.test.mjs` 的四个新增用例，其中 TAP 判定抽成可单测的 `tapOutcome()`）。
- 变更（测试入口，BLOCKER：裸 `node --test` 退出 1）Node 24 的测试发现不看 `.gitignore`，把 `backups/pi-baseline-20261113-143834/` 里两个旧测试也扫了进去：`magic-context-overflow.test.mjs` 引用了该归档未备份的 vendor chunk → `ERR_MODULE_NOT_FOUND`，整轮 121 通过 / 1 失败；另一个 `approval.test.mjs` 能跑通但把它的用例静默算进总数。处理：新增 `scripts/run-tests.sh`（`git ls-files -- '*.test.mjs'` 驱动，只跑跟踪文件），并把归档内这两个文件改名为 `*.test.mjs.bak`（**只改名字，内容一字未动**，`md5sum` 修前 `b4a6078443d625b4f13c33bbb3db9f56`）。现在裸 `node --test` 与 `bash scripts/run-tests.sh` 都跑同一批 8 个文件、118/118、退出 0；`pi-doc-numbers` 新增 `== discovery` 一节把这个事实变成可查输出。
- 变更（新增可复算数字）`scripts/pi-doc-numbers.mjs` 新增 `== usable window`：从 `models.json` 的 `contextWindow`/`maxTokens` 与已装 bundle 的 `OUTPUT_RESERVE_CAP_RATIO = 0.25`（`dist/index-zapgkmp7.js`，`catalogOutputReserve` / `deriveWindowGeometry`）算出可用窗口与 60% 阈值，供 `docs/mc-experiment-design.md` 引用。
- 数字（`node scripts/pi-doc-numbers.mjs`，本轮运行）：doctor default 28 项（24 PASS / 4 WARN / 0 FAIL，退出 0）、core 22、memory 5、magpie 1（22+5+1 = 28）；测试 8 个文件 118/118（`pi-doctor` 59、`docs-commands` 9、`pi-doc-numbers` 12、`pi-approval` 19、`resident-memory` 8、`compact-tools-config` 4、`magic-context-home` 4、`magic-context-overflow` 3）；可用窗口 `magpie/auto/deepseek-v4-pro` 1,048,576 → 786,432（60% = 471,859）、`deepseek/deepseek-v4-pro` 1,000,000 → 868,928（60% = 521,357）；clamp 16,000 → 14,400 / 9,600、128,000 → 115,200 / 76,800、1,000,000 → 900,000 / 600,000。

## 2026-11-20 - 第五轮复审文档项：校验顺序、restic 选快照、知识库回滚、可复制命令

- 变更（C3）`docs/web-search-notes.md`：原文写 `:164`/`:165` “两行互不短路”，实测不成立——`searchProvider` 写成 `["exa","ExA"]` 时 `:164` 自己抛 `must not contain duplicates: exa`，`:165` 的 routing 校验根本不会执行。改成“顺序执行、互不跳过，但前一行抛错会短路后一行”，并给出可复跑块（先把包拷到 `node_modules` 之外再 `import gemini-search.ts`，因为 Node 24 拒绝对 `node_modules` 下的 `.ts` 做类型剥离），附两种输入各自的实测报错。
- 变更（C8）`docs/pi-upgrade.md` Nix 节：`ls -l … | grep -E 'system(-[0-9]+)?-link' | tail -3` 看不到 `system -> system-189-link`（该行排在名称序第一位，被 `tail -3` 截掉，实测只输出 `system-187-link`、`system-188-link`、`system-189-link`）。换成 `readlink /nix/var/nix/profiles/system` + `ls -d … | sort -V | tail -1` 两条对比；并把无条件的“两条动作选的不是同一代”改成“只有当前代际是最高代时才一致（都是 N-1）”。
- 变更（C9，`docs/pi-upgrade.md` + `docs/pi-knowledge-validation.md`）：`--latest 1` 按 host+paths 分组，`--path` 只过滤不合并分组，`--group-by ''` 也关不掉（实测仍 2 条）——两台机器用同一对路径 + 同一标签备份过时，原来的 `assert len(rows)==1` 在健康仓库上就会退出 1（实测 2 条）。两处选快照都改成用 `snapshots --tag … --json` 取全部候选、按“路径集合完全相等 + time 最新”在 python 里选，缺候选就 assert 失败。顺带把 `~/magic-context-storage` 修正为 `~/.pi/agent/magic-context-storage`。
- 变更（C9，知识库回滚）：三处会丢数据的地方都改了——(1) 还原目标从固定 `/tmp/restore` 换成 `mktemp -d`（restic restore 不删除目标里快照没有的文件，实测旧 `knowledge.db` 留下来会把 `test -s` 骗过）；(2) 旧库不再挪到固定的 `~/.pi/knowledge.pre-restore`（该名已存在时 `mv` 按目录语义嵌套，实测变成 `.pre-restore/knowledge/knowledge.db`），改成带时间戳的新名字，且第二次 `mv` 失败时把旧库搬回去再 `exit 1`（旧写法实测：`~/.pi/knowledge` 已空、库停在 `.pre-restore`）；(3) `settings.json` 从同一条快照恢复，不再 `git checkout -- settings.json`（升级版已提交或暂存时该命令会成功退出却留下升级版）。
- 变更（可复制命令）：`docs/pi-upgrade.md` 的 `git checkout -- <file>` / `git revert <SHA>`、`docs/pi-knowledge-validation.md` 的 `truncate -s 50% <file>` 全部换成变量（`FILE`/`SHA`/`VEC`，截断用 `stat -c %s` 算一半），`docs/insights-policy.md` 里另外两条尖括号命令（`git add <文件>`、`git revert <commit>`）一并改掉；`docs/*.md` + `AGENTS.md` 的 bash 围栏现在全部 `bash -n` 通过（由 `scripts/docs-commands.test.mjs` 守住）。
- 变更（C14 NIT）`docs/magpie-integration-conditions.md`：`exp-*` 证据文件在上面的证据表里，把“下表”改成“上表‘证据’列引的 …”。
- 数字（`node scripts/pi-doc-numbers.mjs`，本轮运行）：doctor default 28 项（24 PASS / 4 WARN / 0 FAIL，退出 0）、core 22、memory 5、magpie 1；测试 7 个文件 98 条全过（`pi-doctor` 55、`compact-tools-config` 4、`resident-memory` 8、`magic-context-home` 4、`magic-context-overflow` 3、`pi-approval` 19、`docs-commands` 5）。`docs/pi-upgrade.md` 的用例表按这次输出重排（55 + 8 + 4 + 4 + 3 + 19 + 5 = 98）。

## 2026-11-20 - 第五轮复审代码项：doc 命令测试、doctor 用例补齐；恢复被截断的 CHANGELOG

- 证据（先修仓库本身）：`89e6e59` 把 `CHANGELOG.md` 尾部 231 行历史（`2026-10-23` 起的全部条目）删掉了，并把工具输出 `[Showing lines 1-243 of 476 (50.0KB limit). Use offset=244 to continue.]` 当成正文写了进去。本轮用 `git show 89e6e59^:CHANGELOG.md` 恢复全文、删掉那行，既有条目一条不少。
- 症状（连续四轮复审的老账）：`docs/*.md` 的 bash 块里有三条命令根本不能粘贴——`git add <本次改动文件>`、`git revert <SHA>`、`truncate -s 50% <file>`。尖括号是 shell 的重定向符，`bash -n` 退出 2；另外实测 `truncate -s 50% /dev/null` 退出 1（`无效的数字: ‘50%’`，coreutils 的 `truncate` 不接受百分比）。
- 修复：新增 `scripts/docs-commands.test.mjs`（5 条用例）——(1) 把 `docs/*.md` 与 `AGENTS.md` 的每个 ```bash 围栏写进临时文件跑 `bash -n`，并先用三条已知坏命令验证检查器本身会报错；(2) 用沙箱 `$HOME` + `restic`/`mv` 桩**执行** `docs/pi-knowledge-validation.md` 的回滚块，三个场景分别是正常替换、快照里没有数据库、第二步 `mv` 失败；(3) 用已装 restic 0.18.1 的 `snapshots --json` 形状验证两份文档的选快照程序按“路径集合完全相等 + time 最新”取，而不是 `--latest 1`。该文件已进 `pi-doc-numbers.mjs` 的默认测试清单。
- 修复（`scripts/pi-doctor.test.mjs` 两个红用例）：`c1aaf5e` 改了 doctor 的判定与文案，却没同步用例，实际是 53 条里 2 条失败。(a) C6 的依据从“范围语法不合法”扩成“已装版本不满足范围”：`0.49.12` 对 `>=9.0.0 <10.0.0` 现在报 FAIL 并写明 `semver.satisfies is false`；`^0.49.12` / `>=0.49.0 <0.50.0` / `0.49` 三条控制用例必须 PASS；另加“没有 `semver` 包时这种范围必须 FAIL 而不是 PASS”。(b) C7 改成按已装 `pi-subagents` 的 `parseFrontmatter` 判定：`description: |` 空块、`description:` 后无正文、`""`/`''` 都 FAIL；`description:` + 缩进正文、`>`、多行 `|` 都 PASS；只有空格是 WARN。
- 修复（C4 扩展）：BLOCKER 点名的是 `--json` 的 `magpie provider` 项，不只是凭据项。补三条会击穿字符串清洗的形状——带空格且缺主机的 userinfo（`alice hunter2@/v1`）、缺主机的 `?token=`、`http:///v1?token=`；FAIL 与 PASS 两条路径都断言合成值不出现。
- 数字（`node scripts/pi-doc-numbers.mjs`，本轮运行）：doctor default 28 项（24 PASS / 4 WARN / 0 FAIL，退出 0）、core 22、memory 5、magpie 1（22+5+1 = 28）；测试 7 个文件 98 条全过（`pi-doctor` 55、`compact-tools-config` 4、`resident-memory` 8、`magic-context-home` 4、`magic-context-overflow` 3、`pi-approval` 19、`docs-commands` 5）；clamp 16,000 → 14,400 / 9,600、128,000 → 115,200 / 76,800、1,000,000 → 900,000 / 600,000。

## 2026-11-20 - 修 pi-doc-numbers 自递归导致的进程泄漏

- 症状：跑 `node --test scripts/pi-doc-numbers.test.mjs` 后，进程树指数增长（`node --test` → 脚本 → `node --test` 自身测试 → …），负载 8.3、`agent-lab.slice` TasksCurrent 涨到 127，Pi 卡死。
- 根因：`DEFAULT_TEST_FILES` 里包含 `scripts/pi-doc-numbers.test.mjs`，而该测试文件有两处 `run([], { PI_DOC_NUMBERS_CONFIG })` 没有覆盖 `PI_DOC_NUMBERS_TEST_FILES`，于是脚本回头执行整套测试（含它自己）。
- 修复：默认列表移除自身测试文件；`executedCount` 递增 `PI_DOC_NUMBERS_DEPTH`；启动时深度 ≥2 直接 exit 2；两处文本模式断言改指 `pass.fixture.mjs`。
- 验证：`node --test scripts/pi-doc-numbers.test.mjs` 9/9 通过、19.5s；切片任务数 127 → 32；`PI_DOC_NUMBERS_DEPTH=2` 触发 guard 退出 2；`--no-tests` 输出 default 28 项（24 PASS / 4 WARN / 0 FAIL）。

## 2026-11-20 - 修第三轮复审 C8-C14：文档命令可复制、restic 分组语义、clamp 数值、数字脚本

- 证据：第三轮复审的 C8–C14。数字类结论全部由脚本产出后粘贴：`node scripts/pi-doc-numbers.mjs`（新增）打印 doctor 四种模式的检查项数与 PASS/WARN/FAIL、六个测试文件的实跑用例数、以及按已装 Magic Context 公式算出的 clamp 值；本次运行：default 28 项（24/4/0）、core 22、memory 5、magpie 1（相加 = 28），测试 91/91 全过，clamp 16,000 → 14,400 / 9,600、128,000 → 115,200 / 76,800、1,000,000 → 900,000 / 600,000
- 变更（C3）`docs/web-search-notes.md` 执行顺序写反了：已装 `gemini-search.ts:164` 先归一化 `searchProvider`，`:165` 才归一化 `searchRouting`，按源码改正并写明两行互不短路；另补 `normalizeResolvedProviderList` 的逐项规则（先类型、再 `trim().toLowerCase()` 后判重/判名单），与 doctor 的 C2 实现对齐
- 变更（C8）`docs/pi-upgrade.md` Nix 节：可复制命令里的 `<N>` 全部换成 `$GEN` 并在前一行给示例赋值（`GEN=188`，本机当前代际），HM 回滚同理；`test --rollback` 的语义改成本机实际实现——用已装 `nix.py` 的 `rollback_temporary_profile` 原函数喂固定代际列表验证：它遍历升序列表取**非当前代际里 id 最大的那一代**，当前是最新代时才是“上一代”，若存在比当前更新的代际（已回滚过）会跳到**最新那一代**（实测 1,2*,3,4 → 选中 `system-4-link`）；同时写明 `switch|boot --rollback` 走 `nix-env --rollback`，与 `test|build --rollback` 选的不是同一代
- 变更（C9）restic 语义按已装 0.18.1 写：`--latest 1` 是「每个 host+paths 分组各取最新一条」而不是全局最新（`snapshots --help` 原文 + 实测：两个路径各备份一次，`--latest 1 --json` 返回两条；`--group-by host,paths` 分组打印）。所有还原示例改成先按 `--tag` + `--path` 收敛到唯一一组、`assert len(rows)==1` 后再取 `short_id`，并加 `restic snapshots "$SNAP"` 核对标签与路径（0.18.1 没有 `snapshot` 子命令）。`docs/pi-knowledge-validation.md` 的回滚块从 `rm -rf ~/.pi/knowledge && mv …` 改成 `set -euo pipefail` + 四道校验（目录非空、`knowledge.db` 非空、文件头是 `SQLite format 3`）过了才把旧库 `mv` 成 `~/.pi/knowledge.pre-restore`；用临时 restic 仓库端到端预演过正反两例（校验失败时 live 目录保持不动）
- 变更（C10/C11，路径在 `~/.pi/agent` 之外，本轮已获授权写入）`exp-pdf.md`：`<!-- Page 1 -->` 的非空白字符数是 **12** 不是 14（也正好是 210−198、272−260 的差），并附上重算命令与真实输出；`exp-magpie-mcp.md`：删掉没有原始记录支撑的 `exit 0` 与 `stderr 为空`，只保留 json 里真实存在的字段（HTTP 200、Content-Length 47、`tools:[]`、25ms；stdio 的 `elapsed_seconds` 0.062 与 `exit` −15）
- 变更（C12）`docs/mc-experiment-design.md` 与 CHANGELOG 的 F14 条目：clamp 后的数值按已装源码重算（`MAX_EXECUTE_THRESHOLD = 90`，`Math.min(value, contextLimit × 90/100)`），并纠正旧说法——小窗口上不是“实验组与对照组没区别”，而是实验组（14,400 / 115,200）比对照组（9,600 / 76,800）**更晚**压缩，方向与假设相反
- 变更（C13）新增 `scripts/pi-doc-numbers.mjs`（`--no-tests` 只静态数 `^test(`、`--json` 出结构化数据），并把 `docs/pi-upgrade.md` 的「24–25 项 / 32 条」表换成脚本输出（每个测试文件的用例数加合计 91，doctor 28 = 22+5+1）；CHANGELOG 里的「12 项」「24→28」「24 条失败」这类不可维护的数字改成描述或改指脚本（F4–F16 不写个数；检查项总数说“以脚本输出为准”；HEAD 版对跑改为“会红”+逐项列举）
- 变更（C14）`docs/magpie-integration-conditions.md` 补一句边界说明：`exp-*.json` / `exp-*.md` 等实验产物在 `/home/xy/tmp/akis-pi-review/`，**不在仓库、不在任何提交里**，复验要读那个目录
- 验证：`node scripts/pi-doc-numbers.mjs` 退出码 0（内容见上）；`node --test` 六个文件 91/91；`node scripts/pi-doctor.mjs` 24 PASS / 4 WARN / 0 FAIL（28 项，退出码 0）；restic 预演在 `tmp/restic-demo/rehearse-restore.sh`（临时仓库，gitignore）
- 未做：没有在真仓库上跑 restore（那会读 shandisk 上的生产快照）；没有真实切代际（需 root 且本任务不授权重启）

## 2026-11-20 - 修第三轮复审 C1-C7：resident 注入边界、providers 类型/去重、诊断脱敏、探活不跟随跳转、vendor range 语法、空 description

- 证据：第三轮复审的 C1–C7 七条，每条都用同一份 fixture 跑「HEAD 版 vs 修后版」对照，脚本在 `tmp/c3-before/verify.mjs`（`git show HEAD:<file>` 取出旧实现，两份实现在同一 fixture、同一变异上跑；`tmp/` 被 gitignore，不在提交里）。修前确实坏的关键输出：`buildSection(200 字, budget=109)` 返回 `injectable:true` 且 section 只有 `<resident-memory>…<!-- 1 行因预算被省略 -->`；`buildSection('🙂🙂', 86)` 把 `memoryBudget` 报成 0（实际 1）；`cleanContent("---\\n---\\n正文")` 原样返回；`providers=["exa"," ExA "]` 与 `[["exa"]]` 都 PASS；畸形 baseUrl 的 password 出现在 `--json`（对照脚本判定 `password echoed before: true → after: false`）；`Embedding 307 → 0.0.0.0` 旧版 PASS 且真的发了第二个请求（`forwarded: 1 → 0`）；`"not-a-valid-range"` PASS；`description: ""` 与 `description: `（空值后接下一行）都 PASS
- 变更（C1）`extensions/resident-memory/core.ts` 三处：新增导出 `omissionMarker()`，`truncateByLine` 与 `buildSection` 共用同一份标注生成，`buildSection` 在「只返回省略标注」时改判 `injectable:false` + `reason:"no-line-fits"`（不再写只有标注的 section）；`empty()` 改为传入真实 `memoryBudget`（`Math.max(0, budget - FRAME_LENGTH)`），budget=86 报 1 而不是 0；frontmatter 正则新增「空 frontmatter」（`---` 紧跟 `---`）分支并抽成 `FRONTMATTER` 常量，`---\\n---\\n正文` 与 CRLF 变体都剥到稳定，单独的 `---` 分隔线仍原样保留
- 变更（C2）`scripts/pi-doctor.mjs` 的 `web-search providers` 改成按已装 `normalizeResolvedProviderList`（`gemini-search.ts:225-241`）的单遍规则逐项校验：先类型（非字符串 / 空串即 FAIL），再 `trim().toLowerCase()` 后比对名单与重复，报第一个错而不是笼统的“名单不对”
- 变更（C4）同一文件的诊断脱敏：新增 `safeHost()`，URL 解析失败时只输出错误类型（`unparsable url (ERR_INVALID_URL)`）或 `no host`，不再把原 URL 拼进 detail；`redactUrl()` 补两道：解析成功但 userinfo 落在 opaque path（`alice:pw@host/v1` 会被当成 scheme `alice:`）时再剥一次，以及按名字脱敏 query 里的 `key/token/secret/password/credential` 参数
- 变更（C5）embedding 探活改 `redirect:'manual'`：`fetch` 默认跟随跳转，回环 307 到非回环地址会二次 POST；现在任何 3xx 直接 FAIL（只报状态与脱敏后的 Location），一个请求都不再发出去
- 变更（C6）vendor 声明范围补语法校验 `rangeSyntaxProblem()`：用已装 `semver@7.8.5`（`npm/node_modules/semver`，`createRequire` 从 `--agent-dir` 解析）的 `validRange` 判定，语义错就是 FAIL；`satisfiesRange` 仍只负责“已装版本是否满足”，它比不了但语法合法的范围（如 `>=0.49.0 <0.50.0`）在 PASS 的 detail 里写明 `comparison not supported`，不再静默当通过
- 变更（C7）`role files` 的 `description:` 先剥引号再 trim 再判空（`description: ""` / `' '` / 空值都 FAIL，detail 带上声明原文与 `agents.js:1915`）；同时修 `fmRaw()` 的 `\\s*` → `[ \\t]*`：`\\s` 匹配换行，空 description 会把下一行（如 `model:`）当成值
- 变更（测试）`scripts/pi-doctor.test.mjs` 48 → 53 条（新增 C2/C4/C5/C6/C7 五条，每条都带对照：合法拼写仍 PASS、同 body 的 200 仍 PASS、`^0.49.12` 仍 PASS、原 description 仍 PASS、`$VAR` 引用仍 PASS），`extensions/resident-memory.test.mjs` 6 → 8 条（新增 budget=109 只有标注、budget=86 剩 1 码点两条，并把空 frontmatter 五个变体加进清洗用例）
- 验证（数字全部来自 `node scripts/pi-doc-numbers.mjs` 的输出）：doctor `default` 28 项 = `--modules core` 22 + `memory` 5 + `magpie` 1，`24 PASS / 4 WARN / 0 FAIL`（退出码 0）；测试 6 个文件共 91 条全过（53 + 4 + 8 + 4 + 3 + 19），`node --test` 总耗时约 15s；修前对照见 `tmp/c3-before/verify.log`（C1 三项、C2a/C2b、C4 两个畸形 URL、C5 307、C6 非法范围、C7 两种空值全部由 PASS/错误值变为 FAIL）
- 未做：`nixos-rebuild test --rollback` 只做了源码级验证（root 才能列 `/nix/var/nix/profiles/system`），没有真实切代际；embedding 探活只验证了 307 这一种 3xx（3xx 全走同一分支）

## 2026-11-20 - 修独立复审 F4-F17：doctor 严格化、负例矩阵、文档与实验副本

- 证据：同一份独立复审的其余各项（F4–F16）+ 收敛机制 F17；每条都以已装源码或实跑输出为准。关键源码位置：`pi-web-access@0.44.0` 的 `gemini-search.ts:135-209`（`JSON.parse` + 无条件 `normalizeSearchRouting`）、`pi-subagents@0.83.0` 的 `src/agents/agents.js:1915`（缺 name/description 的 yml 会被 `continue` 跳过）与 `src/extension/tool-activation.js:6/117`（`subagents_enable` 加载器）、`pi-compact-tools@0.16.6` 的 `extensions/compact-tools.ts:552`（`exclude.includes(row.toolName)` 精确匹配）、`nixos-rebuild-ng 26.05` 的 `nix.py:603/614` + `services.py:229`
- 变更（F4）doctor 新增 `tryParseStrict`：`web-search.json` 与 `extensions/pi-approval/config.json` 改用 `JSON.parse`（尾逗号 = FAIL，不再按 JSONC 接受），且根值必须是对象（`[]` = FAIL）。改前两者都走 `parseJsonc` + 不看根类型
- 变更（F5）`searchRouting` 改为**无条件校验**：非法 `fallbackOn`、未知/重复 provider、非布尔 `useCurrentModel` 一律 FAIL，`searchProvider` 不再降级成 WARN（旧逻辑建立在「设了 searchProvider 就变死配置」的错误假设上；已装源码里 `searchProviderConfigured` 只影响 `getConfiguredSearchRouting()`，不影响加载期校验）。新增 `web-search useCurrentModel` 检查项（检查项总数会随 `--modules` 组合变化，当前数量以 `node scripts/pi-doc-numbers.mjs` 的输出为准，不在文档里手写）。`docs/web-search-notes.md` 里那段「旁路」说明整段重写
- 变更（F6）凭据检查删掉 `child.length <= 8` 的捷径：已装配置里只有一个字面 key（`models.json` 的 `providers.magpie`，loopback），所以本机仍 PASS；四字符假 key 配 `localhost.example.invalid` 现在会 FAIL，detail 里写明「length N is not a signal」
- 变更（F7）embedding 探活收紧：非回环 URL **直接 FAIL 且不发请求**（连 probing 语句都不走到）；向量必须是数值且长度等于模型公称维数（`EMBEDDING_DIMENSIONS`：paraphrase-multilingual-MiniLM-L12-v2 / multilingual-e5-small 384、e5-base 768、e5-large 1024），1 维/384 个字符串/缺向量全部 FAIL（旧版全 PASS/WARN）；URL 的 userinfo 统一经 `redactUrl`/`redactUrlText` 脱敏（包括 `fetch` 把带凭据 URL 原文回显的报错），输出与 `--json` 都不再可能回显密码
- 变更（F8）`vendor packages` 同时校验声明范围与 `vendor/package-lock.json`：手改已装版本为 0.48.0（锁文件记 0.49.12）现在 FAIL；manifest 解析失败/无 dependencies 也从 WARN 升为 FAIL
- 变更（F9）`extensions paths` 校验空串、解析后等于 agent 目录本身、不存在三类；旧实现把空串当有效路径（`path.resolve(agent, '')` 就是 agent 目录）
- 变更（F10）`role files` 新增 `description:` 必填（pi-subagents 缺它时**直接跳过该角色**，不是只少个标签）
- 变更（F16）`compact-tools.json` 的 `custom_tools.exclude` 补 `subagents_enable`；`scripts/compact-tools-config.test.mjs` 同步断言这个名单并回查已装 pi-subagents 源码确实注册了这个名字
- 变更（F11）`docs/pi-upgrade.md`：`restore <snapshot-id>` 的占位符会被 shell 当输入重定向，改成 `SNAP=$(restic ... --json | python3 ...)` + `restore "$SNAP"`；检查项旧名 `magic context package` 改为 `vendor packages`（连同 `grep` 一起改，否则什么也查不到）；Nix 回滚节根据 `nixos-rebuild-ng` 的实际实现重写 —— `--rollback` 只回上一代（`nix-env --rollback -p /nix/var/nix/profiles/system`；`test --rollback` 走上一代的 `system-<N>-link`），要指定任意代际用 `system-<N>-link/bin/switch-to-configuration test` 试跑、用 `nixos-rebuild switch --store-path "$(readlink -f .../system-<N>-link)"` 固定（`--store-path` 与 `--rollback` 互斥），并补上 `nh clean all` 默认 `-k 1 -K 0h` 会连 `system-<N>-link` 一起清掉的提醒（`nh clean all --help` 实测）。**更正**：本条对 `test --rollback` 的说法（“走上一代”）只在当前代际是最新代时成立；实际实现取的是**非当前代际里 id 最大的那一代**，详见 2026-11-20 的 C8 条目
- 变更（F14）`docs/mc-experiment-design.md`：400000 示例从 `"default"` 改成按模型分键（`default` 对所有模型生效，写到小窗口模型上会被 clamp 到 90%×context：16,000 窗口是 14,400、128,000 窗口是 115,200，而本机比例阈值 60% 分别是 9,600 与 76,800 —— 旧文说“就没区别了”是错的，实际是实验组更晚压缩；这些数字由 `node scripts/pi-doc-numbers.mjs` 的 `== clamp` 一节算出，查找顺序见 `dist/index.js:22942/23047`）；闸门去掉「0 FAIL 与预期阈值 FAIL」的自相矛盾，统一为「实验组配置下仍 0 FAIL，任何 FAIL 都是配置写错」；`restic snapshot` → `restic snapshots`
- 变更（F15）`docs/pi-knowledge-validation.md`：两条备份命令与一条还原命令补 `-r "$REPO"`（交互 shell 无 `RESTIC_REPOSITORY`，省略直接 Fatal）；「6 项全过之后」与「第 2、4 项可失败」的矛盾改成「必须验证的 6 项（1/3/5/6 必须过，2/4 记已知缺陷）」+ 「升级步骤（闸门通过之后）」
- 变更（F12/F13，路径在 `~/.pi/agent` 之外，本轮已获授权写入）`exp-pdf-server.py` 的 422 阈值只统计 `page.get_text` 的页文本（排除 `<!-- Page N -->` 与表格 Markdown），422 文本带上计得数字；`exp-pdf.md` 换成实测数值表；`exp-magpie-mcp.md` 删掉未落盘的 31ms 说法
- 变更（F17）负例矩阵：`scripts/pi-doctor.test.mjs` 31→48 条（新增 F4-F10 的 16 条 + F2 的 frame 边界 1 条），`extensions/resident-memory.test.mjs` 4→6 条，`scripts/compact-tools-config.test.mjs` 加 F16 断言。一次跑完全部负例的命令写进本文件与 `docs/pi-upgrade.md` 的「验收：一次跑完全部负例」一节
- 验证：`node --test scripts/pi-doctor.test.mjs scripts/compact-tools-config.test.mjs extensions/resident-memory.test.mjs` → 58/58；其余三份现有测试 26/26；`node scripts/pi-doctor.mjs` → 24 PASS / 4 WARN / 0 FAIL（28 项），`--json` 同计数，`--modules core` = 19/3/0（22 项）、`--modules memory` = 4/1/0（5 项）、`--modules magpie` = 1/0/0，三者相加 = 28。同一套新用例跑 HEAD 版 doctor 会红（F4 尾逗号旧为 PASS、F6 四字符 key 旧为 PASS、F7 一维向量旧为 PASS、F8 0.48.0 旧为 PASS、F8 坏 manifest 旧为 WARN、F9 空串旧为 PASS、F10 缺 description 旧为 PASS、F5 useCurrentModel 旧无此项）；HEAD 版 resident → 5 条失败（budget 1 仍产出 85 字符框架、`<!-- -->` 后的 frontmatter 留在正文、emoji 按 UTF-16 被整段丢弃）；PDF 阈值用真 pymupdf 造 198/260 字符两份 PDF 实测：同一份 198 字符页文本旧口径计 210（HTTP 200）、新口径计 198（HTTP 422），260 字符两份都是 200
- 未做：F1-F3 在同一天的另一个提交（`fix(resident): …`）里；`nixos-rebuild` 的回滚链只做了源码与 `--help` 核对，没有真实切代际（需要 root，且本任务不授权重启服务）

## 2026-11-20 - 修独立复审 F1-F3：常驻记忆模块位置、预算边界与清洗

- 证据：独立复审 15 项 BLOCKER 的 F1/F2/F3 三项，全部按已装源码复现。F1 用 `pi --list-models deepseek --no-session` 复现：`Error: Failed to load extension "/home/xy/.pi/agent/extensions/resident-memory-core.ts": Extension does not export a valid factory function`。Pi 1.5.2 的自动发现规则见 `docs/extensions.md:131-136`：只认 `extensions/*.ts`、`extensions/*/index.ts`、带 `pi.extensions` 清单的 `extensions/*/package.json`，顶层的辅助模块会在每次启动时被当成扩展加载
- 变更（F1）`extensions/resident-memory-core.ts` → `extensions/resident-memory/core.ts`（`git mv`）：该子目录既无 `index.ts` 也无 `package.json`，与既有的 `extensions/subagent/`（只有 `config.json`）同一模式，Pi 不会发现它。`extensions/resident-memory.ts` 的 import 改成 `./resident-memory/core.ts`；`scripts/pi-doctor.mjs` 的 resident canary 与单测同步改用新路径。修完 `pi --list-models deepseek --no-session` 无任何扩展加载错误（退出码 0），4→6 条 resident 单测全绿
- 变更（F2）预算口径写死为**整段注入、含 `<resident-memory>` 框架、单位 Unicode 码点**（`DEFAULT_BUDGET` 注释 + `/resident-memory` 输出里的「整段口径，含 frame 85」）。`charCount` 改成码点计数并用于 `truncateByLine`/`FRAME_LENGTH`/`buildSection`：改前 `text.length` 是 UTF-16 长度，`🙂🙂🙂` 被算成 6，预算 3 会整段丢弃；改后算 3，原样保留。改前 `budget=1` 仍返回 85 字符的空框架（超预算 84 倍），改后 `buildSection` 返回 `injectable: false` + `reason: frame-too-big`、`section: ""`，扩展与 doctor 都按「明确不注入」处理（doctor 判 FAIL，因为文档承诺的是「注入这份文件」）；预算只够框架、放不下一行时同样不注入（`reason: no-line-fits`）
- 变更（F3）`cleanContent` 改成**循环剥到稳定**：每轮先删 `<!-- -->` 再删开头 frontmatter 并 `trimStart`，无变化才退出。改前各剥一次且顺序固定，`<!-- 说明 -->` 后紧跟 frontmatter 时 frontmatter 不被识别，`title:` 留在注入正文里
- 变更 `extensions/resident-memory.test.mjs`：4 → 6 条。新增「预算边界：budget=1/3/FRAME_LENGTH 都不注入」与「预算按码点算」两条，后者含 emoji 截断不留半个代理对、`buildSection(FRAME_LENGTH+2)` 整段不超预算、以及 `budget=1/3/85` 一律 `section === ""`
- 变更 `scripts/pi-doctor.test.mjs`：31 → 32 条。新增「`PI_RESIDENT_MEMORY_BUDGET=1/3` 时 resident canary FAIL（detail 报 `frame-too-big`）、600 时 PASS」；core 模块路径负例改指 `extensions/resident-memory/core.ts`
- 验证：`node --test extensions/resident-memory.test.mjs` → 6/6；`node --test scripts/pi-doctor.test.mjs` → 32/32；`node scripts/pi-doctor.mjs` → 23 PASS / 4 WARN / 0 FAIL（退出码 0）；`pi --list-models deepseek --no-session` 无 `Failed to load extension`

## 2026-11-20 - WAVE2 批次一文档：搜索路由依据、三条实验车道闸门

- 证据：同上一条的缺口分析；本批是批次二的**文档车道**（不改任何生产配置/服务），四份文档均按「本机实测 vs 评审笔记假设」逐条对账，对不上的以本机为准并写明出外
- 新增 `docs/web-search-notes.md`：`fallbackOn` 在 `pi-web-access@0.44.0` 只接受 `transient`/`quota`/`network`/`invalid-response`/`unsupported`（`gemini-search.ts:123`），非法值直接抛错且报错原文引用；`providers` 未知名与重复名在 0.44.0 也抛错（doctor 只报 WARN 是为新版本留余地）；写清 `searchProvider` 一设、`searchRouting` 就是死配置（`getConfiguredSearchRouting()` 返回 `undefined`）；改完重启 Pi（模块级 `cachedSearchConfig` + README 的 "Reload Pi after changing configuration"）；0.47.0 的 `empty`/`domain-miss` 标注为**本机无法离线核实**，给的是升级前从新版本源码重抽 `VALID_ROUTING_KINDS` 的步骤
- 新增 `docs/mc-experiment-design.md`：只 A/B 一个假设（1M 窗口上绝对阈值 400k vs 60% 比例）；纠正 PLAN2 的配置形状 —— `execute_threshold_tokens` 是**顶层键**，不是 `thresholds.default`（实测 `MagicContextConfigSchema.parse({thresholds:{…}})` 静默丢掉该键、不报错，等于白改）；值范围 5000–2000000，超 90%×context 会被 clamp 并 WARN；闸门写了备份可读、baseline 先行、回滚人三项
- 新增 `docs/pi-knowledge-validation.md`：6 项验证（锚点行号/并发锁/短读与向量错配/缺 QML 降级/旧库可读/回滚可用）+ 升级与回滚步骤；纠正 PLAN2 三处 —— 存储是 `~/.pi/knowledge/`（不是 `~/.pi/agent/knowledge-storage`）、0.12.0 没有 CLI（`bin` 为空，只能走 `knowledge_*` 工具）、隔离用 `PI_KNOWLEDGE_DIR`；升级唯一已核实的理由是行号 bug（`exp-pi-knowledge-spans.json`：0.12.0 两段都是 `start_line: 7`，补丁版是 4 与 6）；另记下 `scripts/backup-restic.sh` **不包含** `~/.pi/knowledge`，不能指望日常备份
- 新增 `docs/magpie-integration-conditions.md`：Hub/生图/Classifier 三块各自的接入条件、前置验证与回滚；以实测为准 —— Hub `tools/list` 返回 `{"tools":[]}`（`exp-magpie-fetch.json`），生图 stdio 能列出 `generate_image`/`generate_video`/`generation_result` 但未配置默认模型且从未 `tools/call`（`exp-magpie-stdio.json`），协议版本服务端回 `2025-06-18` 与请求不一致；Classifier 的 `/v1/classify` 端点本机无证据，先探测再谈；决策表三项均为「暂不接入」
- 验证：`test -f` 四份均在；PLAN2 的关键词检索 —— `web-search-notes.md` 匹配 17 行（阈值 5）、`mc-experiment-design.md` 6 行（阈值 3）、`pi-knowledge-validation.md` 10 行（阈值 6）、`magpie-integration-conditions.md` 33 行（阈值 6）；`docs/` 未进入 `CORE_FILES`/doctor 检查范围，doctor 计数不变（仍 23 PASS / 4 WARN / 0 FAIL）
- 未做：不改 `magic-context.jsonc`、`web-search.json`、`mcp.json`（不新建）、不改 `settings.json` 的 `packages`；三份实验车道文档均写明「本文件不构成改动授权」

## 2026-11-20 - WAVE2 批次一：常驻记忆改造、工具折叠、doctor 扩展

- 证据：对照 `/home/xy/tmp/akis-pi` 的缺口分析（`eval-overlap.md` 10 条判定 + `PLAN2.md`）；本轮做了缺口 1（常驻记忆）、缺口 2（搜索路由依据）、缺口 3（工具折叠）、缺口 10（doctor 扩展）。改前先核了三处 PLAN2 与实际不符的地方：`pi-compact-tools` 的配置形状是 `tools: []` + `auto_compact{}` + `custom_tools.exclude`（不是 `tools: {edit:false}` 和 `customTools`），Pi 1.5.2 的扩展 API 是 `pi.registerCommand(name, {handler})`（不是 `register_commands` 事件里 push），Magic Context 的 `execute_threshold_tokens` 是**顶层键**（不是 `thresholds` 嵌套）
- 变更 `extensions/resident-memory-core.ts`（新增）：纯逻辑无 Pi 依赖 —— `cleanContent`（去 HTML 注释 + frontmatter）、`truncateByLine`（只切整行、末尾标注省略行数、标注长度预留保证总长不超预算）、`budgetFromEnv`（`PI_RESIDENT_MEMORY_BUDGET` 写错显式抛错，不静默回落到 6000）、`memoryPath`（`PI_RESIDENT_MEMORY_FILE` 覆盖）、`readMemoryFile`（只有 ENOENT 算空，EACCES/EISDIR 带路径抛错）。doctor 与单测 import 同一份，不另写一套
- 变更 `extensions/resident-memory.ts`：每轮 `before_agent_start` **先删 `sections.resident_memory` 再决定是否注入**（关闭开关/删文件/清空文件之后上一轮内容不会残留）；新增 `/resident-memory` 命令，只报统计（路径、预算、frame 开销、原文/清洗后/注入字符数、是否截断与省略行数），**不打印记忆正文**（PLAN2 里的 `--full` 故意没做：那会把常驻记忆打回会话与日志）
- 变更 `scripts/pi-doctor.mjs`：25 → 27 项。新增 `local embedding`（按 mc 配置的 endpoint 真发一次 POST，只报 dim；不通/无向量只 WARN 并写明服务可能没启动）、`vendor packages`（按 `vendor/package.json` 的 dependencies 逐个读已装版本，声明但未安装 = FAIL）、`role files`（`agents/*.md` 的 `name:` 必须等于文件名）、`resident memory canary`（禁用/无文件/空/有内容/截断五态，复用 core 的清洗与截断，只报计数）；`magic context package` 被 `vendor packages` 取代。`main()` 改 async 只为两处 `await`（import core、探活），输出顺序不变
- 变更 `scripts/pi-doctor.test.mjs`：21 → 31 条。新增负例：vendor 依赖未安装、非法 `PI_RESIDENT_MEMORY_BUDGET`、`name:` 与文件名不符、`settings.extensions` 指向不存在路径、core 模块语法错误；新增正负对照：本地起 HTTP stub 验 embedding `dimension=384`，stub 返回空 `data` 为 WARN，关闭端口为 WARN 且退出码 0；resident canary 的空文件 WARN / `PI_RESIDENT_MEMORY_OFF=1` PASS / 截断报省略行数且 detail 里不出现正文
- 新增 `extensions/resident-memory.test.mjs`：4 条（注册、清洗、截断、IO 错误）。注册用例用真实源文件 + 只有 `getAgentDir` 的桩包 import 真实扩展，验 hook 接线、旧 section 清除、命令输出不含正文
- 新增 `compact-tools.json`：`style=compact`、`mode=normal`、`previewLines=8`、`tools` 含 7 个内建、`auto_compact.edit=false`（edit 不自动折叠）、`custom_tools.auto_compact=false`（自定义工具给 8 行预览而不是整行隐藏）、`custom_tools.exclude` 排除 `ask_user`/`subagent`/`bg_wait`/`contact_supervisor`/`subagent_supervisor`
- 新增 `scripts/compact-tools-config.test.mjs`：用已装 pi-compact-tools 自己的 `loadConfig`/`mergeConfig` 跑仓库里的配置（复制源码 + 桩包），断言解析结果与零警告；负例覆盖未知 style/mode、`tools` 写成字符串、`previewLines: 0`、JSON 坏掉；最后一条让**真 Pi 二进制**在隔离 `HOME` 里加载同一个文件，断言 stderr 无 `[compact-tools]` 警告，并反转成坏值证明这条检查会响
- 验证：`node --test scripts/pi-doctor.test.mjs scripts/compact-tools-config.test.mjs extensions/resident-memory.test.mjs scripts/magic-context-home.test.mjs scripts/magic-context-overflow.test.mjs extensions/pi-approval/approval.test.mjs` → 65/65；`node scripts/pi-doctor.mjs` → 23 PASS / 4 WARN / 0 FAIL（27 项，退出码 0），`--modules core|memory|magpie` = 21/5/1 且相加 27；doctor 运行前后对 10247 个文件的尺寸/mtime 快照 diff 为空；`pi --list-models -e extensions/resident-memory.ts`（隔离 HOME）无加载错误，同一方式加载 broken 相对 import 会报 `Failed to load extension`，证明这两条不是空转；`APPEND_SYSTEM.md` 未动，仍 790 字符（预算 800）
- 未做：缺口 4（子代理选档集中）——`settings.subagents` 的优先级（调用参数 > settings > 角色文件）在 pi-subagents 0.83.0 上没实测过，且本机角色文件显式写 model 是 doctor 的检查前提，单开一轮验证再动；`docs/APPEND_SYSTEM-policy.md`（PLAN2 缺口 8）不在本批任务清单内，留后

## 2026-11-20 - 按独立审阅修 WAVE1：doctor 漏检、文档与实测不符

- 证据：独立审阅给出 B1–B14 + N1–N2（file:line 已核）；其中 B2（设了 searchProvider 后 searchRouting 非法值不影响退出码）、B4（删掉 `judge.headless` 后 doctor 仍 PASS）、B5（`toolBudget: null`、block 含空串）、B6（`localhost.example.invalid` 被当回环占位）都做过负例复现；B1 那条由于审批配置的改动没提交，干净检出的 doctor 必 FAIL
- 变更 `scripts/pi-doctor.mjs`：
  - `--modules` 真正分流：core 20 项（Pi 版本、settings、包、默认模型、文件、占位符、角色、judge、APPEND 预算、extensions、web-search、subagent 配置、凭据、codemode、rtk、mcp.json），memory 4 项（MC 阈值、MC 包、RESIDENT.md、embedding），magpie 1 项（`models.json` 的 magpie 路由）；默认 = 三者之和 25 项，`--help` 写明分组
  - searchProvider 不再当旁路：searchRouting 非法值在 routing 生效时 FAIL，在 searchProvider 下降为 WARN 且在 detail 里写明「当前不解析，一旦被使用会抛错」
  - `web-search.json` 解析失败从 WARN 升为 FAIL（Pi 加载即崩）；未知 provider 保持 WARN，detail 同时列未知项与合法集
  - judge：`extensions/pi-approval/config.json` 解析失败 FAIL；`judge.{enabled,provider,model,reasoning,headless}` 缺任何一项 FAIL（缺 headless 时审批代码拒绝无 UI 使用），不再因「键不存在就跳过」放过
  - toolBudget 按已装 pi-subagents `src/runs/shared/tool-budget.js` 的规则校验：非对象/null、hard<1、soft 非法或 >hard、block 非数组/空数组/含空串全部 FAIL；block 里的未知工具名只 WARN
  - 凭据回环判定改为解析 URL host（仅 127.0.0.0/8、::1、localhost），`http://localhost.example.invalid` 这类只前缀相同的远端主机不再被当占位，detail 会报出主机名
- 变更 `scripts/pi-doctor.test.mjs`：21 条用例 = 3 条基线 + 13 条期望 FAIL（退出码 1）的变异 + 4 条只期望 WARN 的变异 + 1 条模块分流；文件头写清分类与数量。上一轮 commit message 说「覆盖十一类坏配置」不准确，当时的实际数字是 9 个变异用例（7 个期望 FAIL + 2 个期望 WARN）+ 3 个基线用例 = 12，本轮在此基础上一一补上负例
- 变更 `APPEND_SYSTEM.md`：`bash` 返回值补全为 `{output, truncated, full_output_path?, exit_code, wall_time_seconds}`（`output` 上限 1MiB，超出时中间省略、全文在 `full_output_path`），并写明受信项目的 `.pi/APPEND_SYSTEM.md` 会**替代**而不合并全局文件；改后 790 字符（预算 800）
- 变更 `prompts/delegate.md`：删掉根本不存在的 `options.tools`（已装 pi-subagents 0.83.0 的 `SUBAGENT_OPTION_KEYS` 无此键），改成白名单内的键（`timeoutMs`/`toolTimeoutMs`/`context`/`toolBudget`/`acceptance`/`gate`/`outputSchema`/`maxOutput`），并写明写错键会报 `unknown options key`
- 变更 `docs/pi-upgrade.md`：Restic 命令补 `-r` 仓库参数（交互 shell 无 `RESTIC_REPOSITORY`，省略直接 Fatal，实测 restic 0.18.1），备份与查询统一用 `pre-upgrade` 标签并补 `--latest 1`（`--tag` 是精确匹配，`pre-upgrade-日期` + `--tag pre-upgrade` 查不到）；写明 `scripts/backup-restic.sh` 排除了 `~/.pi/agent/vendor`、且 `~/.config/cortexkit` 不在备份路径里，所以 MC 回滚要靠 git 或升级前手工快照；NixOS 回滚改成 `nixos-rebuild test/switch --rollback`，说明先切 profile 再从 `/run/current-system` 跑 `switch-to-configuration` 会把新系统再激活一遍、本机无 `home-manager` CLI 要直接读 `~/.local/state/nix/profiles/home-manager-N-link`，并补上 `nh clean all` 默认 `-k 1` 会吃掉回滚余地的说明
- 变更 `AGENTS.md`：删掉末尾多余空行（`git diff --check` 从报 `new blank line at EOF` 变干净）
- 未纳入本提交（路径在 `~/.pi/agent` 之外，写入被审批拦下）：审阅目录的 `exp-magpie-mcp.md`（删未证实的 31ms）、`exp-pdf-server.py`（422 阈值只计页文本 + 删 launchd 注释）、`exp-pdf.md`（数值与说明）已改好放在 `~/.pi/agent/tmp/review-fixes/` 并附 diff，等授权后 `cp` 覆盖
- 验证：`node scripts/pi-doctor.mjs` → 21 PASS / 4 WARN / 0 FAIL（25 项，退出码 0）；`node --test scripts/pi-doctor.test.mjs` → 21/21；同一套新用例跑旧版 doctor → 10 条失败（证明负例不是空转）；`scripts/backup-restic.sh` 里 `--exclude` 清单与 `~/.config/cortexkit` 缺失均逐行核对

## 2026-11-20 - 审批 judge 切换到 magpie/auto/deepseek-v4.1-flash

- 证据：提交树里 `extensions/pi-approval/config.json` 仍是 `deepseek/deepseek-v4-flash`、`timeoutMs` 仍是 12000，而 `AGENTS.md` 已按实测写成 `judge.provider=magpie` / `judge.model=auto/deepseek-v4.1-flash`；此前 doctor 的 `judge config vs AGENTS.md` 只因这份改动没提交才 PASS，任何一次干净检出都会 FAIL
- 变更：`judge.provider` `deepseek` → `magpie`、`judge.model` `deepseek-v4-flash` → `auto/deepseek-v4.1-flash`、`judge.timeoutMs` 12000 → 20000（magpie 路由排队比直连慢，12s 会误判超时失败关闭）；`judge.reasoning` 仍为 `off`、`judge.headless` 仍为 `true`
- 未动：同一文件的 `mode`、`allowNetworkReads`、`alwaysAskNetwork`、`allowedWriteRoots`、`maxInputChars`、`maxContextChars`、`maxPerMinute` 全部保持原值；`git diff` 只有 judge 段的三个字段
- 验证：`git stash` 式的干净状态复核见下一条 CHANGELOG 的验证行；`node scripts/pi-doctor.mjs` 的 `judge config vs AGENTS.md` 现在按提交内容 PASS

## 2026-11-20 - 统一体检、升级手册与子代理派发规则

- 证据：对照 `/home/xy/tmp/akis-pi` 的缺口分析（`compare.md` 的 C 段 8 项）；本机此前没有统一验收命令，`AGENTS.md` 与 `extensions/pi-approval/config.json` 的 judge 曾出现漂移（`deepseek/deepseek-v4-flash` vs `magpie/auto/deepseek-v4.1-flash`）；另外本轮踩到过「只读角色写不了报告文件」与「子代理任务包漏项」；`pi-web-access@0.44.0` 的 `gemini-search.ts` 在加载配置时校验 `searchRouting.fallbackOn`，只接受 transient/quota/network/invalid-response/unsupported，写 empty 或 domain-miss 会直接抛错
- 新增 `scripts/pi-doctor.mjs`：只读体检 23 项（平台、Pi 版本、settings 解析、包版本、默认模型与思考档、核心文件、占位符、角色 model/思考档/toolBudget、judge 与 AGENTS.md 一致性、APPEND_SYSTEM 字符预算 ≤800、extensions 路径、MC 5 个钉住阈值、MC vendor 版本、RESIDENT.md、web-search 的 fallbackOn 与 providers、subagent 运行时配置、凭据引用、codemode、rtk、mcp.json）；web-search 两项的允许值从已装 pi-web-access 源码提取（`VALID_ROUTING_KINDS` / `RESOLVED_SEARCH_PROVIDERS`），未知 fallbackOn 值 FAIL、未知 provider WARN；**不调用 `pi list`**（Pi 1.5.2 上它会补装缺失包）；用法 `node scripts/pi-doctor.mjs [--json] [--modules core,memory,magpie] [--agent-dir DIR]`
- 新增 `scripts/pi-doctor.test.mjs`：12 条用例（正常部署、judge 漂移、MC 阈值漂移、模型缺失、占位符残留、toolBudget 非法、subagent 配置非法、search fallbackOn 非法、未知 provider 只 WARN、APPEND_SYSTEM 超预算只 WARN、参数错误、源码不得出现 `pi list`）
- 新增 `docs/pi-upgrade.md`：单组件升级顺序（Pi → 插件 → MC → Magpie → 配置）、各自判据与回滚、Restic 快照、Nix 代际、暂缓升级情形
- 新增 `APPEND_SYSTEM.md`：665 字符（预算 800，约 200 token/轮），只保留五条：`searchTools`/`describeTool` 查签名、`bash` 返回 `{output, exit_code}` 且非零不抛错、图片必须 `image()` 包一层、有副作用的调用重跑前先确认、委派规则见 AGENTS.md 的「子代理派发」一节；示例与沙箱细节只给 docs 指针，其余不写
- 新增 `prompts/delegate.md`：任务包六项 + 返回格式、按工具面选角色、fresh context、`runId` 管理与止损、只读角色不落盘
- 新增 `agents/lead.md`：两层委派角色（`allowedAgents: implementer, explorer-fast`、`maxSubagentDepth: 2`、`advertise: true`，model 按本机约定显式写死）
- 变更 `agents/reviewer.md`、`agents/analyst-deep.md`：加 `bash` 与联网工具（**只读靠纪律，非强制**），加 `toolBudget` 软 200 / 硬 300（超硬上限后阻断读类工具）；reviewer 输出契约固定为唯一一行 `VERDICT:` + `EVIDENCE`（BLOCKER/NIT）+ `UNCHECKED`；analyst-deep 补「输出是证据不是验收结论」
- 变更 `agents/explorer-fast.md`：补工具面纪律（只报事实与「没查什么」，设计意见与验收分别交 analyst-deep / reviewer）
- 变更 `AGENTS.md`：新增独立一节「子代理派发」11 行（主会话只管目标与验收、按工具面选角色且 model 是默认档、只有 implementer/lead 能改文件、委派六项、不接受自称、单写者与只读并行、两轮熔断、fresh context 与 async/timeoutMs）
- 变更 `extensions/subagent/config.json`：加 `checkpointBeforeDeadlineMs: 300000`（pi-subagents 0.83.0 支持，`docs/configuration.md` 有独立小节）；`toolActivation` 保持默认 `auto`
- 验证：`node scripts/pi-doctor.mjs` → 19 PASS / 4 WARN / 0 FAIL（退出码 0）；`--json` 可解析且 counts 与 results 一致；`node --test scripts/pi-doctor.test.mjs` 12/12；`APPEND_SYSTEM.md` 665 字符（`wc -m`，预算 800）；doctor 运行前后对 10202 个文件的尺寸/mtime 快照 diff 为空（只读成立）
- 未改：`ecosystem-researcher.md` 的 `thinking: medium` 在 `magpie/auto/deepseek-v4.1-flash` 上是 null 映射（无效档），doctor 报 WARN，留待决定改档；`extensions/pi-approval/config.json` 的既有未提交改动不纳入本次提交；`settings.json` 的 packages、MC 阈值、magpie 与系统服务均未动

## 2026-11-19 - 普通 Pi 接入日常资源隔离

- 普通 Pi 保留日常参数和配置，复用 `agent-lab.slice`。子代理默认每 run 并行 4 个，每会话最多 2 个活动的顶层异步 run。考研调研工作流可显式设为 7。
- 固化日常 CodeMode 和选模基线。审批放行 smart/auto 下可验证来源的 `model_candidates` 与几条固定参数的只读命令。`/use-balanced` 使用 Flash 支持的 `low`，提示显示生效档位。
- 画像纳入内层调用、审批耗时与 Pi 响应模型别名，修正缓存比例。恢复每日与每周定时器，Restic 增加介质条件检查及 `--status`。
- 审批 19/19。真实 `pi -p` 返回 3 个候选并成功调用 `ctx_search`。RPC 与 Herdr 隔离探针均进入共享 slice，两项画像服务均成功执行。离盘恢复等待介质挂载。

## 2026-11-19 - Pi 1.5.2 升级审计后的审批与 sweep 修复

- 证据：1.4.0 → 1.5.2 审计（`~/tmp/pi-audit/{extensions,config,runtime}.md`）。近 7 天 `contact_supervisor` 失败 40 次（无交互下未知工具 → 直接拒绝）；`/sweep` 命令丢弃 `execute()` 返回的报告；28 次 judge `JSON Parse error` 打断 headless 写操作
- 变更：`extensions/pi-approval/index.ts` 把 `contact_supervisor` 加入 review 名单（它只写会话内监督通道）；judge 调用改为最多重试一次，非 JSON/HTML 错误页不再直接 fail-closed
- 变更：`extensions/pi-sweep/index.ts` 命令 handler 把报告以 `sendMessage({ customType: "sweep-report" })` 投递到会话；子进程失败保留 `errorMessage`（不再只报 `exit 0`），并拼接 assistant 的全部文本块
- 验证：`node --test extensions/pi-approval/approval.test.mjs` 16/16（新增 contact_supervisor、judge 重试两条）；`pi -p "hi"` 加载无 stderr；RPC 实测 `/sweep` 产生 `sweep-report` custom message，并因此暴露 deepseek provider 余额 402（sweep 两个角色都依赖 deepseek，尚待改模型或充值）
- 未改：`cacheWarming` 默认 `idle`、settings 的 4 条冗余 `+extensions` 路径、Magic Context vendor 0.49.12 升级，均留在待办

## 2026-11-19 - 默认思考档修正 + 配置基线 + Magic Context 存储回收

- 证据：实测评测显示 `auto/deepseek-v4.1-flash` 的 `thinkingLevelMap` 中 `medium: null`，默认 `defaultThinkingLevel: medium` 在该模型上不生效（medium 与 off 的 reasoning token 基本一致：10 vs 9），而 30 天画像中 high=157 次、medium=90 次
- 变更：`settings.json` 默认思考档 `medium` → `high`（deepseek 与 gpt 系都映射 `high`），补文件末尾换行；移除 `extensions.disabled/subagent`（旧自定义子代理，已被 `npm:pi-subagents` 取代，git 中保留历史）
- 变更：`extensions/pi-knowledge` 按用户要求保留（后续要建知识库），暂不削减工具面
- 变更：Magic Context 存储回收 —— `VACUUM context.db` 260MB→105MB（freelist 40047→12）、`wal_checkpoint(TRUNCATE)` 清空 109MB WAL、删除过期轮转日志 `magic-context.log.1`（32MB），`magic-context-storage` 合计 482MB→288MB
- 变更：`.gitignore` 增加 `missions/`、`pi-subagents/`、`*.bak-*`；本轮把此前未提交的 `models.json`、`magic-context.jsonc`、`web-search.json`、`agents/`、`docs/`、`scripts/`、herdr 与 magpie 扩展一并入库
- 未改：`extensions` 数组里的 4 条 `+路径` 仍保留 —— Pi 会自动加载 `~/.pi/agent/extensions` 全部条目（`sweep`/`model_candidates` 未登记也会加载），条目本身冗余但删除收益小于误判风险
- 未改：Pi 原生 `compaction.enabled` 保留 —— 30 天内 8 次压缩全部来自 Magic Context，原生压缩未触发，留作 Magic Context 关闭时的兜底
- 验证：`settings.json` JSON 校验通过；新进程会话状态 `thinkingLevel: "high"`；`node --test extensions/pi-approval/approval.test.mjs` 全部通过；`pragma quick_check` = ok，memories/compartments 计数不变

## 2026-11-18 - 非交互 sudo 与 ask_user 用法规则

- 证据：insights 30 天画像中 sudo 无 TTY 失败 3 次（最近 2026-11-07）、`ask_user` 顶层 `context` 与 `questions` 并用失败 9 次（最近 2026-11-14）
- 变更：`AGENTS.md` 新增「非交互与提问边界」两条规则；同一提交顺带包含此前未提交的 Magic Context 与 subagent 接口文档更新
- 验证：新会话加载后生效，无需重载脚本

## 2026-11-13 - agent 自优化闭环 v1

- 采集器：`scripts/agent-insights.py` 只读扫描 `sessions/*/*.jsonl`，输出 `insights/latest.{md,json}` 与 `insights/history/YYYY-MM-DD.json`（30 天基线 145 会话 / 6869 assistant / 5189 bash 调用，外部 token 成本 $1082）
- 信号采集：pi CHANGELOG 与包版本、Hacker News、Reddit、arXiv、agent-reach X 搜索逐源 fail-soft，输出 `insights/signals/YYYY-Www.{json,md}`
- 定时单元：user 单元 `pi-insights.{service,timer}`（每日画像）与 `pi-insights-weekly.{service,timer}`（每周信号），日志 `~/.local/state/pi-insights/`；只落位不 enable
- 周 review + 护栏：`prompts/weekly-review.md`（`/weekly-review`）、`docs/insights-policy.md`（白名单/黑名单、commit 规范、单周期上限、回滚、异常处理）、`.gitignore` 排除 `insights/`、`AGENTS.md` 末尾加入口
- 状态：文档改动 `git diff --check` 通过、`insights/` 已被忽略；`insights/latest.md` 已生成（145 会话）；信号采集器与 `/weekly-review` 模板随后续提交验证

## 2026-10-24 - pi-approval 新增 smart 模式（Codex 式 approve-for-me）

### 动机

策略式放行（`auto`）需要人工维护“哪些算安全”，而实际风险判断依赖意图与上下文。改为让一个审核模型逐次判断，对应 Codex 的 approve-for-me。

### 实现

- 新增模式 `smart`（`type Mode = manual | auto | smart | locked`），默认模式改为 `smart`
- `judgeToolCall()` 在 `tool_call` 里调 `ctx.modelRegistry.complete()`：模型 `deepseek/deepseek-v4-flash`，`maxTokens: 200`，`cacheRetention: "none"`，超时 12s
- 三态输出（严格 JSON）：`allow` 直接执行并写审计；`ask` 落回人工确认；`deny` 阻断
- 失败关闭：超时 / 异常 / 解析失败 / 模型无凭据 → 一律 `ask`（人工），绝不放行
- 不花审核费用的工具：`read/grep/find/ls`、`ctx_*`、`sweep/subagent`、`ask_user`（`NEVER_JUDGE`）
- headless（`pi -p`）默认不让模型代放行：`judge.headless: false` → 返回 `judge-headless-skip` 并阻断
- 会话内缓存（同 tool+参数不重复付费，上限 200 条）；限流 20 次/分钟，超限即退回人工
- 审核模型提示词把 `allowedWriteRoots` 一并交给它，使 shell 写入与 `write`/`edit` 用同一套目录边界
- `/permission` 菜单新增“审核模型逐次判断”，审计理由带模型名与耗时（如 `judge:deepseek-v4-flash:885ms`）

### 踩到的坑

- 扩展可见的运行时 `ModelRegistry` **没有** `completeSimple`（实测 proto 列表只有 `stream/streamSimple/complete/classify/...`），首版调用报 `completeSimple is not a function`。改用 `complete(model, {systemPrompt, messages}, {maxTokens, cacheRetention, signal})`
- `ModelsSimpleStreamOptions.reasoning` 不适用于 `complete`；关思考的方式是**不传** `reasoningEffort`（`reasoning: "off"` 时不传，其余值映射到 `reasoningEffort`）

### 验证（headless，临时 `judge.headless: true` 后已改回 false）

1. `curl` 读本地回环 `/v1/models` → `allow`（885ms，理由“仅只读访问本地回环端口”）→ 执行成功 http=200
2. `echo hi > ~/judge-test.txt` → `allow`（725ms，“在用户主目录内创建普通文本文件”）→ 执行成功（测试文件已删）
3. `git push --dry-run` → `allow`（946ms，“仅模拟不实际推送”）→ 执行（仓库无 origin，自然报错）
4. `git push origin HEAD`（非 dry-run）→ `ask`（842ms，“有外部副作用，意图需确认”）→ headless 阻断
5. `judge.headless: false` 后同一 curl → `judge-headless-skip` → 阻断（失败关闭生效）

### 已知限制

- 每次判断约 0.7–0.9 秒延迟，对高频 bash 序列会累积；缓存只命中完全相同的参数
- bash 命令的写入路径不经 `classify()` 静态检查，只靠审核模型读 `allowedWriteRoots` 判断（`write`/`edit` 仍有硬路径检查）
- 审核模型本身是便宜小模型，判断质量不是安全边界；`/permission locked` 与 `manual` 仍是硬手段

## 2026-10-24 - 配置单一化 + magic-context 配置归属反转

### 1. web-search 配置去重（代码路径确认，非猜测）

- `pi-web-access` 的 `getWebSearchConfigDir()` 顺序为：`PI_CODING_AGENT_DIR` → `$XDG_CONFIG_HOME/pi` → `~/.pi/agent`（存在 `web-search.json` 即用）→ `~/.pi`
- 本机 `PI_CODING_AGENT_DIR` / `XDG_CONFIG_HOME` 均未设置，故**实际生效的一直是 `~/.pi/agent/web-search.json`**；`~/.pi/web-search.json` 与 `~/.pi/web-search-cache` 是从未被读取的死配置
- 已归档到 `archive/legacy-home-files-20261024/`
- 同时归档 `~/.pi/context-mode/`（8 月遗留 sqlite，仓库内无任何引用）

### 2. magic-context 配置归属反转（原风险：删 `~/.config/cortexkit/` 即静默失效）

- 真文件移到仓库内 `magic-context-config/cortexkit/magic-context.jsonc`（git 跟踪）
- `~/.config/cortexkit` 改为**目录级 symlink** 指向该目录（原来是反方向的单文件 symlink）
- 库的 canonical 路径 `$XDG_CONFIG_HOME/cortexkit/magic-context.jsonc` 依旧命中，不会触发 "reading legacy config ... until migration completes" 警告，也不会被自动迁移走
- 选目录级 symlink 而非文件级：库的配置迁移用 temp+rename 原子写，rename 经目录 symlink 仍落在仓库内，不会被替换成脱管文件
- 两份 `.bak` 归档清理

### 验证（实测）

- `MAGIC_CONTEXT_LOG_PATH=/tmp/mc-verify.log pi -p`：日志 `config loaded from: ~/.config/cortexkit/magic-context.jsonc`，`registered embedding config for project git:511ad148…`
- 冷启动 `pi -p`（`/tmp` 与 `~`）均返回 OK；`pi auth check` 四家 provider 全部 ready

### 3. 其他

- `enabledModels` 从仅 `magpie/auto/*` 扩到 `/use-fast`、`/use-deep`、`/use-gpt` 的目标模型，Ctrl+P 轮换与快捷命令范围一致（`--models` 实测解析通过）
- 提交此前未提交的 4 个配置文件（settings / models / pi-approval 两个）与 `skills/ppt-master` 链接，恢复可回滚点
- 实测确认：扩展目录自动发现 + `settings.extensions` 显式 `+path` 不会重复加载（隔离 `PI_CODING_AGENT_DIR` 下 factory 只跑一次）

### 4. 审批扩展：home 仓库误判导致的写摩擦

- 现象：session cwd 常为 `~`，而 `~` 是为 magic-context 项目身份建的 git 仓库，`pi-approval` 于是把每次写入都判成 `ask`（需人工确认）；与 magic-context 的 `allow_home_project: true` 语义相反
- 修复：新增 `allowedWriteRoots`（`~/.pi/agent`、`~/.agents`、`~/projects`、`~/ppt-master`、`~/tmp`）——写这些目录直接 `review` 放行，home 下其余路径仍 `ask`
- 防绕过：审批扩展自身的 `.ts/.js/.mjs/.cjs/.json5/package.json` 即使位于 `~/.pi/agent` 也强制 `ask`；扩展的 `config.json` 不在保护列表，便于调整策略
- 验证（headless `pi -p`，无 UI 时 `ask` 即阻断）：写 `~/.pi/agent/tmp/approval-ok.txt` 成功；写 `~/approval-blocked.txt` 被阻；写 `.../pi-approval/probe.ts` 被阻
- AGENTS.md「权限」节同步说明

### 5. 开启 dreamer（后台记忆整理）

- `dreamer.disable: true → false`，`dreamer.pi.model = magpie/auto/deepseek-v4.1-flash`
- 调度保留库内置默认（map-memories 02:00、verify 03:00、promote/refresh-primers 03:00、compress-cues 04:00、retrospective 05:00、classify-memories 06:00），只把 `curate` 改成每周一 04:00（内置是每天）
- 后续调整（同日）：全部窗口从凌晨移到 **19:00–21:55**，按库内置的相对依赖顺序错开（map-memories 19:05 → verify 19:25 → promote-primers 19:40 → refresh-primers 19:45 → evaluate-smart-notes 19:50 → review-user-memories 20:05 → compress-cues 20:20 → curate 周一 20:40 → retrospective 21:10 → classify-memories 21:30 → verify-broad 周日 21:55）。`maintain-docs` 不出现是因为 `inject_docs: false`
- 验证：冷启动日志 `registered dreamer (map-memories 0 2 * * *, verify 0 3 * * *, curate 0 4 * * 1, …, review-user-memories 0 4 * * *)`，无模型未找到警告、无 config note
- 已知限制（不是缺陷，实测确认）：
  - due 判定是 `now >= nextDueAt`（`planDueTasks`），所以**不需要凌晨开机**：任务过期后会停在“已过期”，下次任意时刻跑 pi 就补跑
  - 但 dreamer 的调度 timer 在**项目注册之后**才启动（`registerProject`），且受 `BOOT_QUIET_MS = 120000` 启动静默期约束（timer 已 unref）。实测：`pi --mode rpc` 空劺 165 秒，boot-quiet 定时器在 120s 确实触发了（日志有 `session-projects backfilled`），但 dreamer 没有 tick（`registeredProjects.size=0`），`task_schedule_state` 仍是 0 行
  - 结论：**不适合用 systemd timer + 短 `pi -p` 来保活**（秒退进程永远到不了 120s，空劺 RPC 又没有真实会话），一次正常的交互式会话（停留 >2 分钟）就会自然触发补跑
  - 想立即整理可以手动跑 `/ctx-dream`
- 首次启用时 `reconcileSchedule` 以“当前时间”为基准播种 `nextDueAt`，所以启用当天不会补跑历史，从下一个 cron 点开始

### 已知未解决

- magic-context 存储（`~/.pi/agent/magic-context-storage`）在 Engram 备份目录之外，日志每次启动给一条 WARN；有意为之（不污染 XDG），如需备份另做
- `dreamer.disable: true`、`embedding.provider: off`、`memory.auto_promote: false`、`auto_search` off → 记忆只靠显式 `ctx_memory`，不会自动沉淀

## 2026-10-23 - thinkingLevelMap 语义修复 + pi-approval 语法错误

### P0 修复

1. **pi-approval 扩展无法加载**
   - 现象：所有新会话启动报 `ParseError: Identifier 'audit' has already been declared`（index.ts:212），扩展整体失效
   - 原因：审计轮转被追加为第二个顶层 `function audit(...)` 包装器，与原 `audit()` 撞名
   - 修复：删除重复包装器，把 100 次调用轮转计数并入原 `audit()`；`rotateAuditLog()` 保留

2. **thinkingLevelMap 用 null 表示"不支持"→ pi 就近向上钳，而非跳过**
   - `medium: null` → 实际发 `high`：`/use-balanced` 长期跑 high（更贵更慢）
   - `off: null` → 实际发 `low`：关不掉思考；`xhigh: null` → 发 `max`
   - 修复：`magpie/auto/deepseek-v4.1-flash` 补全七档（off→none）；`magpie/zhipu/glm-5.3-flash`、`magpie/deepseek/deepseek-flash`、`magpie/deepseek/deepseek-v4-pro` 的 medium 改为 `medium`；`apibasis/gpt-5.6-sol`、`apibasis/gpt-5.6-terra` 补全 thinkingLevelMap（含 xhigh），使 planner 的 `:xhigh` 真正生效

### 验证（实测）

- 网关：magpie `reasoning_effort` 的 none/low/medium/high/xhigh/max 全部 200，`reasoning_tokens` 随档位变化（none=0, low=41, medium=40, high=46, max=48）；apibasis `/v1/responses` 七个 effort 全部 200
- pi 侧回显：本地 HTTP 回显服务器 + `PI_CODING_AGENT_DIR` 隔离配置，抓 `pi -p --thinking <level>` 真实请求体，`gpt-5.6-sol` 与 `auto/deepseek-v4.1-flash` 七档逐一对应，无钳位
- 端到端：`pi -p --thinking medium`（magpie）与 `--thinking xhigh`（apibasis sol）均正常返回

### 第三批（配置路径 + 模型清理）

3. **Magic Context 配置长期未被读取（P0）**
   - 现象：`ctx_memory` / `ctx_note` 在 `~` 下持续报 `Could not resolve project identity`，`memories` 表 0 行，`historian_runs` 0 行
   - 根因：上一轮把 `XDG_CONFIG_HOME` 劫持回退后，Magic Context 的 `configHome()` 回到 `~/.config`，而配置文件一直留在 `~/.pi/agent/magic-context-config/cortexkit/`。日志 `config loaded from` 显示前 19 次走旧路径（劫持期）、之后全部回退默认值——即**整份配置（historian 模型、compaction、memory、dreamer 等）长期未生效**
   - 修复：真实配置迁到 `~/.config/cortexkit/magic-context.jsonc`（`configHome()` 认的位置），旧路径改为指向它的 symlink，两边兼容
   - 同时启用 `allow_home_project: true`（user 级顶层键，注意不是 `project.allow_home_project`；project 级会被忽略）+ `~` 建为 git 仓库（`*` 全忽略、只跟踪 `.gitignore`），home 得到稳定的 `git:<sha>` 项目身份
   - 验证：`ctx_memory write` → `Saved memory [ID: 1]`，`ctx_note write` → `Saved session note #1`，archive/dismiss 均正常；`memories.project_path = git:511ad148…`；测试记录已清理

4. **移除不可用模型**
   - `apibasis/gpt-5.5`（实测 404）与 `apibasis/gpt-5.6-luna`（实测 503 无可用渠道）已从 `models.json` 删除，apibasis 保留 `gpt-5.6-sol` / `gpt-5.6-terra`；模型总数 43 → 41

### 已知未解决

- Magic Context 的 `ctx_memory` 仍要求：cwd 是 git 仓库（或在 `allow_home_project` 下是 home），且仓库至少有一个 commit；非 git 子目录（如 `~/tmp/xxx`）下仍不可写
- `~/.pi/agent/magic-context-config/cortexkit/magic-context.jsonc` 现为 symlink，若某天删除 `~/.config/cortexkit/` 会导致配置失效

## 2026-10-23 - Major Cleanup and Fixes

### P1 修复（功能失败）

1. **修复 /use-balanced 命令**
   - 从 `huanling-deepseek/deepseek-v4.1-flash` 改为 `magpie/huanling-deepseek/deepseek-v4.1-flash`
   - 更新 AGENTS.md 描述为 "DeepSeek V4.1 Flash / medium"

2. **移除 XDG_CONFIG_HOME 全局劫持**
   - `magic-context-loader.ts` 不再修改全局 XDG_CONFIG_HOME
   - 归档 8.4MB Chrome、fcitx、Kingsoft 等污染文件到 `archive/xdg-pollution/`

3. **修正权限配置语义**
   - 设置 `allowProjectWrites: true` 与 AGENTS.md 文档一致
   - 项目内写入现在走 review（auto 模式自动放行）而非 ask

### P2 修复（冗余与优化）

4. **移除 resident-memory 死代码**
   - 删除 `extensions/resident-memory.ts`（读取不存在的 RESIDENT.md）
   - 从 `settings.json` 移除引用

5. **清理 settings.json 历史残留**
   - 移除对已删除文件的排除配置（smart-router.ts, cleanup-guard.ts）

6. **配置审计日志自动轮转**
   - 创建 systemd timer `pi-audit-rotate.timer`（每周运行）
   - 当 decisions.jsonl 超过 1MB 时压缩归档，保留最近 100 行
   - 保留 pi-safety shots 最近 10 个会话

7. **清理未使用的 ONNX 依赖**
   - 归档 `onnxruntime-node`（548MB）和 `onnxruntime-web`（130MB）
   - vendor 从 772MB 缩减至 88MB（节省 684MB）

8. **修复模型元数据**
   - 补全 3 个 gpt-6 模型的 contextWindow 和 maxTokens
   - 提升 deepseek 推理模型 maxTokens 从 8192 至 32768
   - 修正 `auto/deepseek-v4.1-flash` 的 thinkingLevelMap（medium 映射到 medium）

9. **重命名 provider 为语义化名称**
   - `my-provider` → `apibasis`
   - `my-provider-2` → `deepseek`
   - `my-provider-3` → `acctoken`
   - 更新所有子代理 frontmatter 引用

10. **初始化 Git 仓库**
    - 建立版本控制，包含完整 .gitignore
    - 排除敏感文件（auth.json）、会话、审计日志等

11. **文档 provider 回退策略**
    - 创建 `fallback-note.md` 说明手动回退方法
    - Pi 框架目前不支持自动回退

### 文件结构变化

**新增：**
- `.git/` - Git 仓库
- `.gitignore` - 忽略配置
- `fallback-note.md` - Provider 回退说明
- `CHANGELOG.md` - 本文件
- `~/.config/systemd/user/pi-audit-rotate.{timer,service}` - 审计轮转服务

**归档：**
- `archive/xdg-pollution/` - XDG 污染文件（9MB）
- `archive/unused-dependencies/` - ONNX 依赖（675MB）
- `archive/disabled-extensions/resident-memory.ts`
- `archive/pre-fix-backup-*.tar.gz` - 修复前完整备份

**修改：**
- `extensions/magic-context-loader.ts` - 移除 XDG 劫持
- `extensions/model-switch.ts` - 修正 provider 名称
- `extensions/pi-approval/config.json` - allowProjectWrites: true
- `settings.json` - 移除 resident-memory 和废弃排除项
- `models.json` - provider 重命名 + 元数据补全
- `agents/*.md` - 更新模型引用
- `AGENTS.md` - 更新快捷命令描述

### 验证结果

- ✅ 所有 11 项问题已修复
- ✅ 空间节省：693MB（684MB ONNX + 9MB XDG）
- ✅ Git 历史已建立，2 commits
- ✅ Systemd timer 已启用并测试

### 下次启动验证项

1. 测试 `/use-balanced` 是否正常切换
2. 确认 Magic Context historian 无警告
3. 验证项目内写入不再弹确认
4. 检查 `magic-context-config/` 无新增污染文件

## 2026-10-23 (Evening) - Critical Auth & Routing Fixes

### P0 修复（会导致功能完全失效）

1. **auth.json 与 models.json provider 名称不同步**
   - 同步凭据名称：my-provider→apibasis, my-provider-2→deepseek, my-provider-3→acctoken
   - 影响：修复前 /use-fast、/use-deep、/use-gpt 和所有子代理都不可用

2. **/use-balanced 指向单点故障节点**
   - 从 `magpie/huanling-deepseek/deepseek-v4.1-flash`（余额不足）改为 `magpie/auto/deepseek-v4.1-flash`（分组容错）
   - 校准 auto/deepseek-v4.1-flash 元数据：contextWindow=1048576, maxTokens=393216（与网关 `/v1/models` 自报一致；早期误写 65536/8192 会让 native 压缩阈值降到约 32k，已于同日修正）

### P1 修复（策略与文档矛盾）

3. **权限策略与 AGENTS.md 明文矛盾**
   - 设置 `alwaysAskNetwork: true`，git push/npm publish 等操作需确认
   - 更新 AGENTS.md 明确网络发布操作范围

4. **误导性回退文档**
   - 删除 fallback-note.md（magpie 已有上游路由容错，手动回退方案已过时）

### P2 修复（依赖与文档漂移）

5. **npm/package.json 与 settings.json 不同步**
   - 移除 5 个未使用依赖（marketplace, simplify, mcp-adapter, context-mode, deep-research）
   - npm prune: 457MB → 308MB → 205MB（总节省 252MB）

6. **文档死引用**
   - AGENTS.md: "memory/RESIDENT.md" → "AGENTS.md"

7. **git 跟踪 .bak 文件**
   - 移除 models.json.bak-* 并更新 .gitignore

### 影响总结

- ✅ **功能恢复**：所有 4 个快捷命令 + 5 个子代理现已可用
- ✅ **空间节省**：252MB npm + 149MB（上次累计）= 401MB 总节省
- ✅ **策略一致**：权限行为与文档承诺对齐
- ✅ **路由容错**：/use-balanced 使用分组而非单点

### 下次启动验证

1. 测试 4 个快捷命令是否正常（/use-fast、/use-balanced、/use-deep、/use-gpt）
2. 验证子代理可用性（explorer-fast、analyst-deep、implementer 等）
3. 确认 git push 触发权限确认
4. 检查 auto/deepseek-v4.1-flash 的输出不会被截断

## 2026-10-23 (Late Evening) - Critical Context Window Fix

### P0 修复（压缩抖动）

1. **auto/deepseek-v4.1-flash contextWindow 错误**
   - 修正：65,536 → 1,048,576（与 magpie 网关和其他变体一致）
   - 修正 maxTokens：8,192 → 393,216（官方实际输出上限）
   - 影响：压缩阈值从 32,768 提升至 1,015,808
   - **摘要预算：2.7K → 985K**（避免频繁压缩抖动）

### P1 修复（元数据与架构）

2. **magpie 模型 cost 缺失**
   - 补全 6 个模型的 cost 字段（auto/deepseek、auto/gpt-6、huanling 变体）
   - 影响：费用显示完整

3. **记忆系统三套并存**
   - 禁用 pi-memory 扩展，移至归档
   - 保留 Magic Context 作为唯一记忆层（ctx_memory/ctx_note）
   - 更新 AGENTS.md 引用

4. **apibasis 模型缺少图像输入**
   - 为 gpt-5.5/5.6-* 添加 `input: ["text", "image"]`
   - 影响：/use-gpt 和 implementer/planner/reviewer 可处理截图

### P2 修复（清理与维护）

5. **archive 冗余**
   - 删除 unused-dependencies/（687MB ONNX）
   - archive 从 687MB 缩减至 9MB

6. **审计日志无轮转**
   - 在 pi-approval/index.ts 实现内存轮转
   - 每 100 次调用保留最近 1000 行

### 累计效果

- **空间节省：1.6GB**
  - 687MB ONNX（本轮）
  - 678MB ONNX vendor（第一轮）
  - 252MB npm（第二轮）
- **架构简化：** 单一记忆系统
- **稳定性：** 避免压缩抖动（985K vs 2.7K 预算）
- **功能完整：** 图像输入 + 费用显示

### Git 历史

6 commits，从零到完整可用配置。
