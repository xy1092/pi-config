# 委派任务模板

按下面的结构给子代理写任务包。缺项的任务先补齐再派，不要靠猜。

## 任务包

按 APPEND_SYSTEM.md「委派纪律」里的六项写，缺项先补齐再派，不要靠猜。

1. **目标**：一个可验证的交付物（"改 X 让 Y 通过"，不是"看一下 X"）。
2. **精确路径与所有权**：绝对路径；哪些文件归它写，哪些只读；同一 worktree 只允许一个写者。
3. **已知证据**：已读过的文件、已跑过的命令与输出、已确认的约束。子代理不继承本会话上下文，没写进去的等于不存在。
4. **约束与禁区**：不许改的文件、不许调的工具、不许发布/推送，以及项目规则里相关的几条（贴原文，不要"参照 AGENTS.md"）。
5. **必跑检查**：构建、测试、lint、运行时验证，写清命令和期望结果。
6. **验收标准**：PASS/FAIL 判据；需要附证据的数字（计数、耗时、行号）；必须复现的行为。

额外指定**返回格式**（算验收标准的一部分）：写代码的给改动文件清单 + 验证输出；审查的给唯一一行 `VERDICT:` + 证据；调研的给结论 + 出处 URL。

只读角色写不了报告文件：需要落盘的报告改用 `implement`，或由主会话自己写。

## 按工具面选角色

不看模型看工具面（只有 5 个通用角色）：`explore` 侦察（只读，无 shell）、`analyze` 证据与架构方案（只读，有 `exec_command`/`pty_session`，无 `write_stdin`）、`implement` 写（`exec_command`/`pty_session`/`write_stdin`/edit/write）、`review` 验收（只读，工具面同 `analyze`，输出唯一一行 VERDICT）、`lead` 两层带队（`implement` 全部工具 + `subagent`，只能派 `implement`/`explore`，慎用）。

命令行工具是 `exec_command`（长任务返回 `session_id` 用 `pty_session` 轮询，交互输入才用 `write_stdin`）；旧文档里的 `bash` 已不存在。写多步 workflow 前先读技能 `pi-workflow-notes`：用 `options: { script: "..." }` 传脚本、脚本内禁用 `${...}` 模板插值、并行多个写者必须 `worktree: true`、`subagent_supervisor` 回复协议、`modelResponseAliases`。

默认模型档位在 `settings.json` 的 `subagents.agentOverrides`，思考档在角色文件（`agents/*.md` 的 `thinking:`）；
两处都会被调用上的 `model:` 覆盖，确实需要别的档位时就在这里显式写（例如熔断后要最强档 `magpie/group/gpt6.2` 派一次 `implement`），
不要再去改角色文件。临时改变运行方式用 `options`，合法键以 `subagent({ action: "guide", options: { topic: "tool-reference" } })` 为准（常用 `timeoutMs`、`toolTimeoutMs`、`context`、`toolBudget`、`acceptance`、`gate`、`outputSchema`、`maxOutput`、`script`）。**没有 `options.tools`**（写错键会直接报 `unknown options key`）；真的要给子代理额外工具，只能新建或改角色文件的 `tools:` 白名单。

## fresh context

子会话只拿到：任务、角色、适用指令、显式工具、选定扩展。MC 项目记忆与压缩归主会话，子会话不继承。所以任务包自包含，别写"如前所述"。

## 调用与管理

- 单个有界子任务：`subagent({ agent, task, cwd })`；独立并行任务用 `workflow` 脚本里的 `runs.all`；有依赖的串行用 `runs.run` 或 `runs.lanes`。
- 用法不确定时先 `subagent({ action: "guide", options: { topic: "tool-reference" } })`。
- 保留返回的 `runId`：`subagent({ action: "status", id })` 看状态与 transcript，`action: "resume", message` 追问，`action: "stop", id` 止损。
- 长任务用 `async: true` 并给 `options.timeoutMs`，完成会唤醒，不要轮询。
- 卡住的 run 直接停掉并报告观察到的状态；不要中途换委派引擎，不要改写旧 run 的历史去凑结果。
- 不接受子代理自称完成：自己查它的 diff、构建、测试输出。
- 需要人工决策或超出授权范围时，让它 `contact_supervisor`，不要自行扩权。
