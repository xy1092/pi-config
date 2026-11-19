---
description: 基于实测数据与外部信号做 agent 自优化周度 review，产出可直接应用的改动与提案
argument-hint: "[focus]"
---
# Agent 自优化周度 Review

目标：把最近一周的**实测数据**和**外部信号**转成两类产出——低风险、可直接应用的改动，以及需要人工决策的提案。可选聚焦方向：${1:-全部（失败率 / 重复命令 / 外部信号）}。

## 1. 读取输入（全部读完再下判断）

1. `~/.pi/agent/insights/latest.md` —— 使用画像：规模、模型与思考档、工具失败率与失败原因、bash 命令族、重复命令、重会话、配置上下文。
2. `~/.pi/agent/insights/latest-diff.md` —— 与上一份 `insights/history/*.json` 的增量：`new_failures`（新失败样本）、`disappeared_failures`（已消失）、`worse_tools`（失败率恶化）、`new_repeated_cmds` / `new_cmd_families`（新重复命令），以及 `trend`（会话数 / token / 总失败数变化）。若文件缺失或早于 `latest.md`，先生成：

   ```bash
   cd ~/.pi/agent && /etc/profiles/per-user/xy/bin/python3 scripts/agent-insights.py --diff
   ```

3. `~/.pi/agent/insights/signals/` 里最新的 `YYYY-Www.json` 及其同名 `.md` 摘要 —— pi 官方更新、Hacker News、Reddit、arXiv、X 的外部信号（含每个源的 `error` 字段）。
4. `~/.pi/agent/docs/insights-policy.md` —— 低风险白名单/黑名单、commit 规范、回滚方式、每周期上限。若该文件尚不存在，以 `~/.pi/agent/insights/DESIGN-brief.md` 的「用户已确认的决策」为准，并在输出里明确提示策略文件缺失。
5. `~/.pi/agent/AGENTS.md` —— 现有规则，避免重复提案已在执行的约束。

## 2. 分析要求

- **失败率**：只对样本数 ≥5 的工具下结论。区分「仍在发生」（`last_seen` 在近 7 天内）与「已消失」，后者不提案。
- **误用型失败优先**：同类报错 ≥3 次且参数形态一致（例如参数塞进错误字段、把结构化参数传成 JSON 字符串、缺必填字段）才认定「可直接消掉」。
- **重复命令**：只处理近 30 天 ≥10 次的命令族，判断该做成脚本/技能、写进 AGENTS.md，还是本来就该重复（后者写明「不提案」）。
- **趋势优于绝对值**：结合 `insights/history/` 近几份 JSON 判断是恶化还是单日噪声；单日波动不提案。
- **外部信号**：只挑与本仓库工作流（pi 配置与升级、工具使用、上下文工程、prompt caching、子代理编排、MCP）直接相关的条目。

## 3. 硬性约束

- **禁止凭印象提案**：每条结论必须引用具体数据——工具名 + 报错原文 + 次数（含 `last_seen`），或命令 + 次数，或信号文件中的来源 + 标题。缺证据就写「证据不足，暂不提案」，不要凑条目。
- **遵守 `docs/insights-policy.md`**：白名单之外的一律归入中高风险；黑名单（`settings.json`、`models.json`、`auth.json`、`extensions/`（尤其 `pi-approval`）、`magic-context-config/`）**不得给出可直接应用的 diff**，只能作为提案讨论。
- 本次 review **只产出提案**：不修改文件、不 `git commit`、不 `systemctl enable`、不重启任何服务。用户确认授权后再落地。
- 不要为了让数字变好看而改统计口径（`scripts/agent-insights.py`、`scripts/collect-signals.py` 的判定逻辑不是「优化目标」）。

## 4. 输出格式

### A. 本期结论摘要
最多 5 行：最值得做的 3 件事，每件一行，各带一句证据。

### B. 低风险可直接应用的改动
每条包含：
- **证据**：具体数据（工具/命令/信号 + 次数 + `last_seen`）
- **文件**：仓库相对路径
- **diff**：` ```diff ` 代码块，路径完整、可直接 `git apply`
- **预期效果**：影响哪个指标、预计变化幅度
- **回滚**：一条命令

### C. 中高风险提案
每条包含：
- **问题陈述** + 证据
- **选项** ≥2（必须含「保持现状」）
- **风险与依赖**
- **推荐**及理由

### D. 外部信号判断
表格：`来源 | 标题 | 判断（值得跟进 / 明确不跟进 / 待观察） | 理由`，理由要引用信号 JSON 里的具体字段或摘要原句，不要泛泛而谈。

### E. 下期观察点
本期无法定论、需要下周数据才能判断的 1–3 条。

## 5. 用户确认授权后应用低风险改动

```bash
cd ~/.pi/agent
git add <files>
git commit -m "[auto-insight] <触发数据> → <改动说明>"
```

单次 commit 影响 ≤3 个文件，改动需能一条 `git revert` 回滚，并在 `CHANGELOG.md` 追加一行。
