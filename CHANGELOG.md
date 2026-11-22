# Pi Agent Configuration Changelog

## 2026-11-22 - G5：默认关闭的隔离请求探针

- `pi-runtime-probe.mjs --yes` 只向本机合成端点请求，输出工具名/schema 字节与 resident 标记，独立 HOME/agent-dir，不加载生产 MC/审批。
- 本机单请求实测 14220 B、5 工具 schema 共 10396 B、resident=true、exit0；隐私与默认无执行有测试。
- 预算/限深/扩展只记录已装共享模块合成边界；真实前后台 child 按父会话决定保留 TODO，未冒充运行通过。

## 2026-11-22 - G6：搜索空结果回退仅做隔离评估

- npm 发布版本确认至 0.48.0；隔离安装后，真实路由模块在 empty/domain-miss × provider省略/auto 四场景均 exa→brave，返回 1 条。
- 新增无公网 fetch 夹具及升级/回滚说明；生产维持 0.44.0，当前仍通过人工显式切换 provider 处理空结果。

## 2026-11-22 - G2：知识库补丁来源与构建身份纳入 Git

- `vendor/pi-knowledge/` 固定 v0.15.0 upstream commit、归档四补丁、记录现装 dist/src 的 90 文件 SHA-256；从基线重建全等。
- identity 脚本提供校验与验证后覆盖；doctor 新增 FAIL 级身份检查，裸包/被覆盖产物不再只靠版本号放行。
- 保留精确 npm 来源，避免 630 MiB 第二套依赖树；隔离 npm 本地安装确实生成 QML optional lock，但 file: 临时来源不写生产。registry lock 的元数据限制已明确记录。

## 2026-11-22 - 审计 G1/G3/G4：full 模式如实可见、无效 thinking 修掉、文档事实对齐

- **G1（审批默认模式）**：`extensions/pi-approval/config.json` 的持久默认是 `full`（不拦截、不写审计），
  而 AGENTS.md 仍写默认 smart。AGENTS.md 改写为「持久默认 full + smart/auto/manual/locked 为可选模式 + full
  与 defaultProjectTrust 分层」；`index.ts` 的 `Mode` 补上 `full` 并注明提前返回不执行 classify/judge/record；
  `approval.test.mjs` 新增 full 模式用例（7 种调用均不阻断、不调 judge、不写记录、不问用户）；
  doctor 新增 `approval mode` 检查：输出实际 mode，与 AGENTS.md 的 `permission.mode` 不一致或缺失时 WARN
  （full 是明确选择，不 FAIL），非法 mode 才 FAIL。config.json 未改。
- **G3（无效 thinking）**：按 `models.json` 的 `thinkingLevelMap`，`explorer-fast` 的 `off`（auto Flash 为 null）
  改 `low`，`ecosystem-researcher` 的 `medium`（同样为 null）改 `low`；MC `historian`/`dreamer` 的
  `magpie/deepseek/deepseek-v4-pro` 后备 `medium`（null）改 `high`，两处都改并 python3 读回确认；
  doctor 新增 `magic context model thinking`，逐个校验主/后备模型的档位并在不匹配时 WARN 且列出有效档位。
- **G4（事实漂移）**：task-dispatcher 技能删掉「implementer 用 GPT Terra」「analyst-deep 不能联网」并把模型
  唯一来源指向 `settings.subagents.agentOverrides` + 角色文件、补同 worktree 单写者约束；delegate.md 改成
  「默认档位在 agentOverrides、思考档在角色文件」；AGENTS.md 写者按实际 tools 面（implementer/lead/
  kaoyan-researcher 可写，builtin 未禁用）；`docs/pi-upgrade.md` 去掉写死的 doctor 计数（改为以
  `node scripts/pi-doc-numbers.mjs` 输出为准）、pi-knowledge 改 0.15.0 + 4 补丁、Pi 入口改为
  `~/.local/bin/pi` → `scripts/pi` → Nix Pi 的实际链路；`docs/pi-knowledge-validation.md` 的 0.12.0 标为
  升级前、「工作树有未提交补丁」改为已提交状态下的核验、回滚改两步、~/tmp 补丁来源标为待固化项；
  `docs/magpie-integration-conditions.md` 分类接口改指 `modules/magpie/magpie.ts` 的 `typesafe-system-one`
  （`/v1/systemone`），工具规则改指 `pi-approval/index.ts` 的 `classify()` 并注明 full 下不会被调用。
- **数字**（本轮最终运行，`node scripts/pi-doc-numbers.mjs`）：doctor default 28 项 = 25 PASS / 3 WARN / 0 FAIL
  （core 21 = 19/2/0、memory 6 = 5/1/0、magpie 1 = 1/0/0），全部退出 0；3 条 WARN 是空 RESIDENT.md、
  rtk 未装、mcp.json 缺失（均为此前既有可选项；角色 thinking 无效与审批模式不一致两条 WARN 已消失）；
  `bash scripts/run-tests.sh` → 8 个文件 133/133、退出 0（`pi-doctor` 68、`pi-approval` 20、`docs-commands` 9、
  `pi-doc-numbers` 17、`resident-memory` 8、`compact-tools-config` 4、`magic-context-home` 4、
  `magic-context-overflow` 3）。
- **未做**：审批 config 仍是 `full`（G1 只改文档/类型/检查，不改用户选择的运行模式）；MC 后备模型未真发请求，
  只做了映射与 doctor 校验；知识库补丁仍未迁出 `~/tmp`（G2）。

## 2026-11-22 - 常驻角色改走 magpie 路由（deepseek 直连余额不足）

- 现象：`explorer-fast` 默认档 `deepseek/deepseek-v4-flash` 起子代理即失败，错误 `deepseek API error (402) Insufficient Balance`。
- 改动：`settings.json` 的 `subagents.agentOverrides` 中 `explorer-fast` → `magpie/auto/deepseek-v4.1-flash`、`analyst-deep` → `magpie/auto/deepseek-v4-pro`（其余三角色不变）。
- 验证：真起 explorer-fast 子代理，回执 meta 显示 `model: magpie/auto/deepseek-v4.1-flash:off`，6.1 秒完成；doctor 24 PASS / 4 WARN / 0 FAIL。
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

[Showing lines 1-178 of 708 (50.0KB limit). Use offset=179 to continue.]