# Agent 自优化策略（insights-policy）

适用范围：`/weekly-review`，以及任何依据 `insights/` 数据提出的 agent 自我修改。
总原则：**低风险自动 + 其余只提案**；凡自动改动必须落成 git commit，可随时回滚。

## 数据来源

- `insights/latest.md`、`insights/latest.json`：本地使用画像，由 `scripts/agent-insights.py` 只读扫描 `sessions/*/*.jsonl` 生成。
- `insights/history/YYYY-MM-DD.json`：每日快照，用于趋势判断与 `--diff` 对比。
- `insights/signals/YYYY-Www.{json,md}`：外部信号，由 `scripts/collect-signals.py` 采集（pi 版本与 CHANGELOG、Hacker News、Reddit、arXiv、agent-reach 的 X 搜索），每个源 fail-soft。
- `insights/` 整体被 `.gitignore` 排除：原始样本可能包含 prompt 原文、路径与私人会话历史，**不要提交、不要外传**。

## 低风险：允许自动改动（但必须 commit）

### 1. AGENTS.md 追加规则行

- 单次追加 ≤15 行，只允许在文件末尾或相关章节末尾**追加**新段落/列表项；不改写、不删除、不重排既有内容。
- 必须附证据：命中的是「重复型」信号时要求 ≥10 次重复命令族；命中的是「失败型」信号时要求同一失败模式 ≥3 次，且 `last_seen` 在 30 天内（已消失的问题不追）。
- 证据写进 commit message 与 CHANGELOG 条目，例如「web_search 44 次无 query（2026-10-14..11-13）」。

### 2. 明显参数误用修正

- 证据必须是完整样本：工具名 + 报错原文 + 出现次数，且次数 ≥3。
- 落地形式仍是「在 AGENTS.md 对应章节追加检查规则」，不改工具实现、不改扩展。

### 3. insights 相关脚本

- 可以新增分析/报告脚本，或增强 `scripts/agent-insights.py`、`scripts/collect-signals.py`。
- 硬性要求：纯标准库、只读会话数据、不联网写入、失败不留半截 JSON、60 秒内跑完。
- 不修改已有 skill 的既有逻辑，不修改扩展与配置。

以上三类之外的改动一律走提案流程。

## 黑名单：禁止自动改动

- `settings.json`、`models.json`、`auth.json`（含任何 `*.bak-*` 备份）
- `extensions/` 整个目录，尤其 `extensions/pi-approval/`（审批白名单与 `config.json`）
- `magic-context-config/`
- 任何 `/etc` 路径（含 `/etc/nixos`），任何系统服务操作（系统级 `systemctl`、`nixos-rebuild`）
- 删除或重排 `AGENTS.md`、`CHANGELOG.md` 的既有内容
- 已有 skill 的核心逻辑

命中黑名单时只能产出提案，列出证据与建议，由用户手动实施。

## Commit 规范

```bash
# 尖括号是 shell 的重定向符：占位符一律写成变量（`git add <本次改动文件>` 连 `bash -n` 都过不了）
FILES="AGENTS.md"                     # 换成本次改动的文件，多个用空格分隔
MESSAGE="[auto-insight] 触发数据 → 改动"
git add -- $FILES
git commit -m "$MESSAGE"
```

示例：

```
[auto-insight] web_search 44 次空 query（30 天） → AGENTS.md 追加 query 必填规则
[auto-insight] ssh root@<host> 重复 60 次 → AGENTS.md 追加远程操作建议
[auto-insight] edit 10.2% 失败率、edits 传成 JSON 字符串 3 次 → AGENTS.md 追加参数校验规则
```

- 一个 commit 只做一件事，涉及文件 ≤3 个。
- message 必须能追溯到具体信号（工具名 / 次数 / 时间窗，或信号文件名）。
- 不 `--amend`、不 force push、不 push 远端；不 `git add` 与本次改动无关的文件。
- 每个自动改动都要在 `CHANGELOG.md` 顶部追加一行记录（日期 + 改动 + 触发数据 + commit 说明）。

## 单周期上限

- `AGENTS.md` 单次追加 ≤15 行，且必须附证据。
- 同一文件一周内自动改动不超过 2 次。
- 单次 review 产生的自动 commit ≤3 个，一周累计 ≤5 个。

超限即停止自动改动，剩余项转为提案。

## 回滚

按内容定位引入改动的 commit：

```bash
cd ~/.pi/agent
git log --oneline -5
git log --oneline -S "本次新增的字符串" -- AGENTS.md
```

撤销（默认方式，保留历史，可在已共享的提交上安全使用）：

```bash
COMMIT=HEAD            # 换成要撤销的那个提交
git revert --no-edit "$COMMIT"
```

只有在提交从未离开本机、且确认无其他分支/工作区依赖时，才可以用 `git reset --hard "$COMMIT"`。

回滚同样要在 `CHANGELOG.md` 记一行（回滚了哪条自动改动、原因）。回滚后如果同一信号再次出现，先说明为何上次的规则不成立，再重新提案。

## 异常处理

- **数据不足不出提案**：会话数 <20，或该工具的调用数 <10 时，不基于这条信号改任何东西。
- **指标恶化时禁止自动改**：核心指标（bash / edit / subagent 失败率、外部 token 成本、压缩次数与 context_edit 次数）相对上一份快照变差 >20% 时，本周期只出提案并附两侧对比数据，不做自动改动。
- **采集失败**：某个源或某天快照缺失时跳过，不拿残缺数据下结论；脚本报错只记录，不中断其余流程。
- **连续被否决**：同一提案两次被用户否决后停止重提，先问清楚判断标准。

## 中高风险改动：只提案

提案必须包含：≥2 个方案（含「不改」）、每个方案的风险与依赖、推荐选项与理由、预计影响面（文件、行为、回滚代价）。用户决定后人工实施。

## 数据保留

- `insights/history/`：保留最近 90 天。
- `insights/signals/`：保留最近 12 周。
- `~/.local/state/pi-insights/*.log`：自行清理或接 logrotate，不自动删除。

`insights/` 可整体删除后重新生成，不影响 pi 运行。
