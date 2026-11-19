---
name: task-dispatcher
description: 为复杂编码任务选择已配置的 Pi 子代理，或在用户要求多角色独立分析、并行探索、独立审查时使用。
---

使用 subagent 工具；角色来自 ~/.pi/agent/agents/ 下的 Markdown 定义。

- explorer-fast：快速查找文件、符号、依赖；DeepSeek Flash。
- analyst-deep：分析复杂日志和大量证据；DeepSeek Pro。
- planner：复杂实现的具体方案；GPT Sol。
- implementer：代码实现与验证；GPT Terra。
- reviewer：独立检查具体缺陷；GPT Sol。

单任务使用 {"agent":"explorer-fast","task":"完整任务","cwd":"绝对目录"}。
并行任务使用 {"workflow":"parallel","args":{"tasks":[{"agent":"explorer-fast","task":"任务A"},{"agent":"reviewer","task":"任务B"}]}}。
有依赖的串行任务使用脚本 workflow，按顺序 await runs.run；具体语法先读取 pi-subagents skill。不要使用旧版顶层 tasks/chain 参数。
模型按用户指定覆盖；需要联网的调研先确认角色工具包含 web_search/fetch_content 或 bash。explorer-fast、analyst-deep 默认只有本地只读工具，不能直接联网；可由主会话取得官方资料，再交给它们分析。

每个任务需包含必要背景、目标、相关路径和交付物；子进程使用新上下文。
简单改动由主代理完成。并行探索建议 2–3 个任务，上限 4 个同时执行。
多个实现任务写不同文件；存在依赖时串行执行。收到结果后核对关键证据，再继续或汇总。
用户要求多方会商时，让 2–3 个相关角色独立分析一次，由主代理汇总分歧；不自动展开辩论轮次。

