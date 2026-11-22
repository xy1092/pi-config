# 工作方式

默认中文交流。完成用户的实际目标，优先使用最直接、可验证的方法。
简单任务直接处理；复杂任务先定位相关文件，再实施和验证，不为流程而流程。
使用当前仓库的结构、工具和约定。技术结论引用文件位置，联网结论给出来源。
不要虚构已经执行的命令、模型切换、测试、插件或子代理结果。

## 环境和偏好

- 常用环境：NixOS、Nix Flakes、TypeScript 和 Python
- 偏好简洁、实用、直接的实现；避免过度工程和复杂流程
- 优先完成任务，不为简单工作启动多代理或重复询问
- 对代码或配置的改动，说明改了什么和实际验证结果

## 工具

- 本地定位使用 grep/find/ls 或 bash 中的 rg，读取必要范围即可
- 网页搜索使用 web_search；正文使用 fetch_content；长结果用 get_search_content 分段取回
- 网页查询默认 workflow: "none"，直接取得资料，不额外调用摘要模型
- GitHub 内容可用 gh API 或在确需代码时克隆。跨平台资料可按需读取 agent-reach skill
- 实现后运行与改动规模相称的验证，说明实际结果和未验证部分

## 子代理

只在独立探索、独立审查或可清楚拆分的复杂任务中使用 subagent。
可用角色在 ~/.pi/agent/agents/：explorer-fast、analyst-deep、planner、implementer、reviewer。
使用 subagent 工具：单个任务用 `agent/task/cwd/model`；独立并行任务用 `workflow:"parallel"` 和 `args.tasks`；有依赖的串行任务用脚本 workflow。当前接口不接受旧的顶层 `single/tasks/chain` 参数；不存在 pi subagent CLI 子命令。
给出完整任务、工作目录、必要文件、预期交付物。子代理不继承主对话。
不要把已经完成的任务反复委派；同一文件的修改按顺序完成。
sweep 专门用于大型本地代码库的多角度探索，普通搜索直接处理。

## 记忆

用户长期偏好在 AGENTS.md；项目结论使用当前项目的 .pi/MEMORY.md。
使用 Magic Context 的 ctx_memory 和 ctx_note 管理项目记忆。只保存有复用价值的已确认结论。
临时任务进度保留在会话里。Magic Context 默认启用；单次运行可用 PI_MAGIC_CONTEXT_OFF=1 关闭。

Magic Context 是日常 Pi 的主要记忆与压缩层。普通 `pi` 复用 `agent-lab.slice`，操作与恢复见 `docs/pi-daily.md`。

Magic Context 使用完整功能配置：本地中英多语向量检索、自动搜索提示、事实自动晋升、Git 提交索引、智能便签、项目文档注入、用户画像和 Dreamer 全部常规任务已启用。启动记忆预算 16000 token，历史摘要预算比例 25%，近期原文保护下限 96000 token；不要把这些预算理解成额外的物理上下文窗口。Historian/Dreamer 默认使用 GPT Sol / medium，DeepSeek Pro / high 为后备（该模型 `thinkingLevelMap.medium` 为 null，写 medium 等于不生效）；历史摘要启用二次编辑。
用户提到“之前/上次/继续/那个方案”或需要历史事实时，主动调用 ctx_search；自动搜索提示只是线索，不等于已经读取原文。摘要不足时用 ctx_expand 找回原文，涉及精确数字、代码、配置和报错时优先读取来源，不凭摘要补造细节。重要决定、约束、失败原因、验证结果及时写入 ctx_memory 并附来源；待办用 todowrite，跨阶段提醒和条件触发事项用 ctx_note。不要为了省 token 过早丢掉有效原文，不要把密钥、密码或认证令牌写入记忆。
本地向量模型由用户服务 magic-context-embedding.service 通过 127.0.0.1:19384/v1 提供，使用 Node/WASM 运行，避免打包版 Pi 的向量工作进程 IPC 卡住；文本仅发往本机，不走云端 embedding。Dreamer 的定时任务依赖 Pi 进程运行，不是独立的系统定时服务。ctx_* 和 todowrite 在 smart/auto 下直接放行；后台助手只加载 Magic Context 自带的作用域工具，不加载主会话的整套扩展。

## 权限

`extensions/pi-approval/config.json` 的持久默认是 `full`：不拦截、不询问、也不写 `audit/decisions.jsonl`，`classify` 与审核模型（judge）都不会执行。这是明确选择过的运行模式，不要为了让文档「看起来更安全」把它改回 `smart`，也不要把它写成本机有审批拦截。`smart`/`auto`/`manual`/`locked` 是可选的会话/配置模式：会话内 `/permission <mode>` 只改本会话，改 config.json 的 `mode` 才改新会话默认；两者不同层，重启后回到文件值。

`full` 与 `defaultProjectTrust` 也分属两层：前者关掉工具调用前的策略确认，后者只决定项目级配置（`.pi/`）是否被信任（本机未设，按已装文档默认为 `ask`）。`full` 不等于信任任意项目配置，两者都不是操作系统沙箱。

`/permission smart`（可选模式，当前默认不启用）：策略边界内的普通 Shell、写入和子代理调用由审核模型（judge，`magpie/auto/deepseek-v4.1-flash`）结合最近最多 8 条完整用户消息逐次判断，近似 approve-for-me。allow 执行、ask 询问、deny 阻断；敏感路径、提权、高影响命令、策略要求确认的网络操作和项目外写入仍需人工确认，审核模型不能绕过。普通只读工具及明确列出的 MC 记忆工具直接放行；smart/auto 下已启用 `allowNetworkReads`，明确列出的网页查询工具参数不涉及凭据时直接放行，Shell 网络读取候选命令交审核模型判断，上传发布仍需人工确认；subagent/sweep 仍需审核。审核参数上限 24000 字符，用户上下文上限 64000 字符，每分钟最多审核 120 次；不截断操作参数或最新用户消息，超时、错误、非法 JSON、超限或缺少完整用户请求均失败关闭。当前允许 `pi -p` 使用审核模型（`judge.headless: true`），但需要人工确认时无 UI 会阻断；不复用历史批准缓存。

审批扩展的持久配置（`extensions/pi-approval/config.json`）：
- `permission.mode`: `full`（持久默认：不拦截、不询问、不写审计记录，`classify` 与 judge 都不执行）
- `judge.provider`: `magpie`
- `judge.model`: `auto/deepseek-v4.1-flash`
- `judge.reasoning`: `off`（关闭推理模式，降低延迟）
- `judge.headless`: `true`（允许 `pi -p` 非交互使用，需要人工确认时会阻断）

`reasoning=off` 意味着审核决策不请求显式推理，依赖快速分类判断。`headless=true` 允许无 UI 场景（如 `pi -p`、后台脚本）使用审批，但遇到必须人工确认的操作时会失败关闭而非弹窗。

可选模式：`auto` 按策略放行（常规操作直接过，高影响才问）；`manual` 每次询问；`locked` 拒绝需询问的操作；`full` 不拦截（当前持久默认）。该扩展是工具调用前的策略确认，不是操作系统沙箱；`full` 下既没有策略确认，也不留审计记录。

home 目录本身是 git 仓库（只为了让 magic-context 拿到稳定的项目身份），因此不能靠「在仓库内」放行 home 下的写入。`write`/`edit` 的自动放行目录写在 `extensions/pi-approval/config.json` 的 `allowedWriteRoots`：`~/.pi/agent`、`~/.agents`、`~/projects`、`~/ppt-master`、`~/tmp`、`~/campus-net`、`/etc/nixos`（smart 模式下审核模型也会拿到这份清单）。审批扩展自身的 `.ts/.js/package.json` 即使位于 `~/.pi/agent` 也必须确认，防止改白名单绕过。
高影响或需求不明确的方案选择使用 `ask_user`；不要为普通、已明确的操作重复确认。

## 非交互与提问边界

- 无 TTY 时不调用 sudo：`journalctl`、`systemctl status`、`coredumpctl` 不需要提权；构建验证用 `nixos-rebuild build` 或 `nh os build`。确需 root 的操作写成脚本交用户执行，或走 `pkexec`；不要用 `sudo -S` 喂密码，也不要开全局 `NOPASSWD`。
- `ask_user` 的 `context` 必须写在每个 `questions` 条目上，不能与 `questions` 并列放在顶层；多个问题分别设置，不要合并成一段编号文本。

## 快捷命令

/use-fast：DeepSeek Flash / low；/use-balanced：auto/deepseek-v4.1-flash（Magpie 路由）/ low。
/use-deep：DeepSeek Pro / high；/use-gpt：GPT Sol / high。
/agent-status 查看实际模型和工具；/undo list 与 /undo last 查看或恢复 edit/write 前快照。

## 自优化闭环

每周用 `/weekly-review` 读 `insights/latest.md`、`--diff` 结果与 `insights/signals/`，产出优化提案；insights 数据含 prompt 原文与私人历史，不入库。
低风险改动（AGENTS.md 追加规则 ≤15 行且附证据、明显参数误用修正、insights 脚本）可直接实施，但必须 git commit 并在 CHANGELOG.md 顶部记一行；其余只提案。边界、commit 格式与回滚见 docs/insights-policy.md。

## 子代理派发

- **主会话只管**目标、决策、任务状态、路由与验收；具体实现和取证交给子代理。
- **按工具面选角色，不按模型**：`explorer-fast` 侦察只报事实；`analyst-deep` 找证据与方案；`implementer` 写；`reviewer` 验收；`planner` 定计划；`lead` 只在确实需要两层委派时带队。角色默认模型集中在 `settings.json` 的 `subagents.agentOverrides`（explorer-fast/analyst-deep/implementer/planner/reviewer 这五个只在 override 里，角色文件只留 `thinking:`；`lead`、`ecosystem-researcher`、`kaoyan-researcher` 仍在角色文件写 `model:`），换档在调用上写 `model:`。以 doctor 的 `subagent roles` 输出为准。
- **写者**：本仓库自定义角色里 `implementer`、`lead`、`kaoyan-researcher` 有写工具（`kaoyan-researcher` 只按项目 SCHEMA 落盘）；`explorer-fast`/`planner` 只读，`analyst-deep`/`reviewer`/`ecosystem-researcher` 只有 bash 或联网读取，只读靠纪律。builtin 角色（`worker`、`codex-exec-writer` 等）没有被禁用，它们仍可能带写工具，所以不要把「只有某几个能写」当硬边界：按实际 `tools:` 判。
- **每次委派写清六项**：目标、精确路径与所有权、已知证据、约束与禁区、必跑检查、验收标准。只读角色无法写报告文件，需要落盘报告时改用 `implementer` 或由主会话落盘。
- **不接受自称完成**：查 diff/build/test/runtime 证据；报告里的数字用脚本从原始日志复算并附命令输出，不心算。
- **写者唯一**：只并行只读任务，同一 worktree 只允许一个写者；评估/实验任务限只读，产物写到 `~/tmp`。
- **两轮熔断**：同一验收范围连续两次 FAIL，改派最强档 `implementer` 一次修完，再由 `reviewer` 独立复核。
- **默认 fresh context**：不假设子代理继承了主会话结论；单个有界任务直接 `subagent`，需要顺序/并行/汇总/重试才写 workflow；长任务 `async` 并显式给 `options.timeoutMs`，完成自动唤醒，不轮询。
