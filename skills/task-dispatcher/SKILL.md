---
name: task-dispatcher
description: 为复杂编码任务选择已配置的 Pi 子代理，或在用户要求多角色独立分析、并行探索、独立审查时使用。
---

使用 subagent 工具；角色来自 ~/.pi/agent/agents/ 下的 Markdown 定义。

- explorer-fast：快速查找文件、符号、依赖（只读）。
- analyst-deep：分析复杂日志和大量证据（只读，有 exec_command 与联网读取工具）。
- planner：复杂实现的具体方案（只读）。
- implementer：代码实现与验证（可写）。
- reviewer：独立检查具体缺陷，给出 VERDICT（只读）。

模型与思考档的唯一来源：默认档位在 `settings.json` 的 `subagents.agentOverrides`，思考档与工具白名单在
角色文件（`agents/*.md` 的 frontmatter）。本文件不重复列模型——写在这里的数字只会过期（曾经把 implementer
写成 GPT Terra，与本机实际路由不符）；要确认当前值，读这两个来源，不要读本文。

单任务使用 {"agent":"explorer-fast","task":"完整任务","cwd":"绝对目录"}。
并行任务使用 {"workflow":"parallel","args":{"tasks":[{"agent":"explorer-fast","task":"任务A"},{"agent":"reviewer","task":"任务B"}]}}。
有依赖的串行任务使用脚本 workflow，按顺序 await runs.run；具体语法先读取 pi-subagents skill。不要使用旧版顶层 tasks/chain 参数。
任务确需换模型时在调用上写 `model:`；联网能力按角色文件的 `tools:` 确认：`analyst-deep`、`reviewer`、
`ecosystem-researcher`、`kaoyan-researcher` 有 web_search/fetch_content，`explorer-fast` 与 `planner`
只有本地只读工具。需要联网调研就换有网络工具的角色，或由主会话取得官方资料再交给只读角色分析。

每个任务需包含必要背景、目标、相关路径和交付物；子进程使用新上下文。
简单改动由主代理完成。并行探索建议 2–3 个任务，上限 4 个同时执行。
**同一 worktree 只允许一个写者**：并行只派只读任务；多个实现任务要么串行，要么各自用独立的 worktree/目录，
不要指望「写不同文件」就不冲突。存在依赖时串行执行。收到结果后核对关键证据，再继续或汇总。
用户要求多方会商时，让 2–3 个相关角色独立分析一次，由主代理汇总分歧；不自动展开辩论轮次。

