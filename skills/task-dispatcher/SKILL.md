---
name: task-dispatcher
description: 为复杂编码任务选择已配置的 Pi 子代理，或在用户要求多角色独立分析、并行探索、独立审查时使用。
---

使用 subagent 工具；角色来自 ~/.pi/agent/agents/ 下的 Markdown 定义，只有 5 个通用角色：

- explore：只读定位文件、符号、依赖与调用链，带 web_search/fetch_content（没有 shell）。
- analyze：只读证据分析（大日志、文档、复杂上下文）与原 planner 承担的架构方案设计，有 exec_command/pty_session 与联网，没有 write_stdin。
- implement：代码实现、调试与验证（可写，有 exec_command/pty_session/write_stdin 与联网）。
- review：独立验收具体缺陷，输出唯一一行 VERDICT（只读，工具面与 analyze 相同）。
- lead：两层带队，implement 全部工具 + subagent，只能再派 implement/explore，嵌套深度上限 2。

模型与思考档的唯一来源：默认档位在 `settings.json` 的 `subagents.agentOverrides`，思考档与工具白名单在
角色文件（`agents/*.md` 的 frontmatter）。本文件不重复列模型——写在这里的数字只会过期；要确认当前值，
读这两个来源，不要读本文。

单任务使用 {"agent":"implement","task":"完整任务","cwd":"绝对目录"}。
并行任务使用 {"workflow":"parallel","args":{"tasks":[{"agent":"explore","task":"任务A"},{"agent":"review","task":"任务B"}]}}。
有依赖的串行任务使用脚本 workflow，按顺序 await runs.run；**写多步 workflow 前先读技能 `pi-workflow-notes`**
（用 `options: { script: "..." }` 传脚本、脚本内禁用 `${...}` 模板插值、并行多个 implement 写者必须
`worktree: true`、`subagent_supervisor` 回复协议、`modelResponseAliases`）。不要使用旧版顶层 tasks/chain 参数。
任务确需换模型时在调用上写 `model:`（熔断升级用 `magpie/group/gpt6.2`）。
5 个角色都有 web_search/fetch_content，联网调研不需要为了工具面换角色；需要跑命令才算证据的场合用
`analyze` 或 `review`，只有 `explore` 完全没有 shell。

每个任务需包含必要背景、目标、相关路径和交付物；子进程使用新上下文。
简单改动由主代理完成。并行探索建议 2–3 个任务，上限 4 个同时执行。
**同一 worktree 只允许一个写者**：并行只派只读任务；多个实现任务要么串行，要么各自用独立的 worktree/目录，
不要指望「写不同文件」就不冲突。存在依赖时串行执行。收到结果后核对关键证据，再继续或汇总。
用户要求多方会商时，让 2–3 个相关角色独立分析一次，由主代理汇总分歧；不自动展开辩论轮次。
