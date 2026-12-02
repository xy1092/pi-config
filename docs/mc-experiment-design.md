# Magic Context 参数 A/B 实验设计（草案，未执行）

本文件只写设计与闸门，**不改生产配置**。任何一节要落地，先按「闸门」一节给出实测数据，
再单独提交；本文件本身不构成改动授权。

> **2026-12-02 现状**：本文件仍是设计稿，但生产配置此后已按 Phase 4 瘦身采纳了实验组方向——
> `memory.injection_budget_tokens` 16000 → 3000、`execute_threshold_percentage: 60` →
> `execute_threshold_tokens: { "default": 400000 }`、`dreamer.disable: true`。
> 因此下面「当前基线」表与「本机 60% 阈值」一列保留的是**设计时**的对照数据，不再是现值；
> 现值以 `magic-context-config/cortexkit/magic-context.jsonc`、`docs/pi-daily.md` 与
> `scripts/pi-doctor.mjs` 的 `PINNED_MC` 为准。

## 当前基线（生产值，勿在实验前改）

`magic-context-config/cortexkit/magic-context.jsonc`（`~/.config/cortexkit/` 那份是同值副本，
doctor 的 `magic context thresholds` 项只分别校验两份配置的钉住值，
不比较 `language` 等其它键；全量一致性需另跑
`cmp -- ~/.pi/agent/magic-context-config/cortexkit/magic-context.jsonc ~/.config/cortexkit/magic-context.jsonc`）：

| 键 | 当前值 | 含义 |
|---|---|---|
| `memory.injection_budget_tokens` | 16000 | 每轮注入预算 |
| `execute_threshold_percentage` | 60 | 压缩触发比例（相对窗口） |
| `protected_tokens` | 96000 | 近期原文保护下限 |
| `history_budget_percentage` | 0.25 | 历史摘要预算比例 |
| `historian_timeout_ms` | 600000 | 摘要超时 |
| `language` | `zh` | 中文召回 |

内存中的 Magic Context 是 vendor 里的 `@cortexkit/pi-magic-context@0.49.12`；
`magic-context-storage` 会随会话增长；实验前运行 `du -sb ~/.pi/agent/magic-context-storage`
记录当时的字节数（不维护易过期的静态大小）。**实验前必须备份该目录**（`scripts/backup-magic-context.py`
或 `restic backup`），数据库没有降级路径。

## 采集方案（只读，不改配置）

在 3 类会话上各采 10 轮以上的真实数据，全部只记**元数据**（字符数、耗时、次数），
不把 prompt 原文、记忆正文写进采集文件：

1. **每轮注入量**：在 `magic-context-loader.ts` 里临时给 `before_agent_start` 加一行
   `console.error("mc-inject " + JSON.stringify(charCounts))`（只记 section 名与字符数），
   会话结束后从 stderr 汇总。退出前删掉这行，不要提交。
2. **摘要耗时**：historian 调用前后的时间差（`historian_timeout_ms` 是上限，不是常态）。
3. **召回质量**：人工标注。会话里出现"上次确认的 X"时，检查 `ctx_search` 是否召回那次对话；
   记录遗漏案例的间隔、关键词与会话长度。评分口径固定为 5 分制，同一人打分。

采样场景（各 10 个会话，任务类型分布 50% 编码 / 30% 分析 / 20% 规划）：

- 长编码会话（≥30 轮，多文件改动）
- 长分析会话（读日志/文档，产出报告）
- 跨天续接会话（`--continue` 或 `--resume`）

## 唯一要 A/B 的假设

**假设**：在长窗口模型上，把比例阈值（60%）换成绝对阈值 400000 token，
压缩更早触发，单轮成本下降而召回质量不降。

“长窗口”不是“1M 窗口”：本机 `models.json` 里这两个模型的 `contextWindow` 分别是 1,048,576 与
1,000,000，而 Magic Context 还要先扣掉输出预留（`min(maxTokens, 25% × context)`，见已装
`window-geometry.ts` 的 `deriveWindowGeometry` / `OUTPUT_RESERVE_CAP_RATIO`），真正参与阈值的
可用窗口和 60% 基准分别是：

| 模型 | contextWindow | 输出预留 | 可用窗口 | 本机 60% 阈值 |
|---|---|---|---|---|
| `magpie/auto/deepseek-v4-pro` | 1,048,576 | 262,144 | 786,432 | 471,859 |
| `deepseek/deepseek-v4-pro` | 1,000,000 | 131,072 | 868,928 | 521,357 |

这四个数字由 `node scripts/pi-doc-numbers.mjs` 的 `== usable window` 一节从 `models.json` 与已装
bundle 算出，不要手算。旧文把这两个模型按 `1,000,000 × 60% ≈ 600k` 记，而 600k 是"合成可用窗口
恰为 1,000,000"时的值：对比基线整体偏大，实验组的提前量会被算错。

不做的事：不动 3k/16k 注入预算、不动 Dreamer 与自动晋升、不动 Git 索引、
不测多 profile（本机只有一份配置）。

### 实验组 / 对照组

- 对照组：当前生产配置（60% 比例阈值）
- 实验组：绝对阈值 `execute_threshold_tokens`，**按模型分键**，只对 1M 窗口模型生效；
  其它模型保持比例阈值。键名与形状按已装 0.49.12 的 schema 校验代码
  （`vendor/node_modules/@cortexkit/pi-magic-context/dist/index-1k729e4f.js:5726`）：
  它是**顶层键**，接受 `default` 与按模型名分键，范围 5000–2000000，
  超过 `90% × context_limit` 会被 clamp 并打 WARN
  （`dist/index.js:22969` 的 `execute_threshold_tokens clamped:`）：

  ```jsonc
  "execute_threshold_tokens": {
    "magpie/auto/deepseek-v4-pro": 400000,
    "deepseek/deepseek-v4-pro": 400000
  }
  ```

  **不要写 `"default": 400000`**：`default` 对所有模型生效（`resolveTokensMatchWithKey`
  先按 `modelKeyLookupOrder` 试 `provider/model` → 裸模型名 → 破折号前缀，最后才落到
  `default`，`dist/index.js:22942` 与 `:23047`），直接写到 16K/128K 窗口的模型上会被 clamp 到
  `90% × context_limit`，而 clamp 后的值仍**高于**比例阈值，实验组反而比对照组更晚压缩，
  方向与假设相反。按模型分键才是这个假设的写法。

  clamp 的具体数值不用手算：`dist/index-53xdqb3d.js:299` 的 `var MAX_EXECUTE_THRESHOLD = 90;`
  与 `resolveExecuteThresholdDetail` 里的 `Math.min(value, contextLimit × 90/100)`，
  `node scripts/pi-doc-numbers.mjs` 会把它们连同本机比例阈值（`execute_threshold_percentage: 60`）
  一起算出来（输出末尾 `== clamp` 一节）：

  | 模型窗口 | 90% 上限（clamp 后） | 本机比例阈值 60% | 谁更早压缩 |
  |---|---|---|---|
  | 16,000 | 14,400 | 9,600 | 对照组（9,600 < 14,400） |
  | 128,000 | 115,200 | 76,800 | 对照组 |
  | 1,000,000 | 900,000 | 600,000 | 实验组（400,000 不被 clamp） |

  这张表只看“窗口 → 比例”的换算（窗口是输入值），不是上面那两个模型的真实可用窗口；真实值见
  「唯一要 A/B 的假设」一节的两行数字。它只说明为什么不能写 `default`，不影响长窗口上的 A/B。
  所以“写到小窗口上实验组与对照组没区别”是错的：区别存在，但是**反向**的（实验组更晚压缩）。

  注意：不要写成 `"thresholds": { ... }` 这种嵌套形状。schema 里没有这个键，
  且 `MagicContextConfigSchema` 不是 strict object：多写的键会被**静默丢掉**
  （实测 `parse({ thresholds: { default: { execute_threshold_tokens: 400000 } } })`
  返回的对象里没有 `thresholds`，也不报错），看起来改了其实没生效。
  同位置的比例键 `execute_threshold_percentage` 只接受 20–90 的数字或按模型分键的对象；
  `execute_threshold_tokens` 的值小于 5000 会被 schema 直接拒掉。

- 样本：每组 10 个长会话，任务类型分布一致

### 指标与判据

| 指标 | 采集方式 | 采纳条件 |
|---|---|---|
| 平均每轮 token（含缓存命中） | 会话 JSONL 汇总 | 实验组低 15% 以上 |
| historian 调用次数 / 总耗时 | stderr 时间戳 | 不高于对照组 |
| 召回质量 | 5 分制人工评分 | ≥ 4.0 且不低于对照组 |
| 会话完成时间 | 首轮到结束 | 不显著变差（±10%） |

采纳需要 **token 指标与召回质量同时达标**；任一项不达标即保持 baseline。
单看 token 更省就切阈值，是本机明确避免的做法（省的是预算，丢的是事实）。

### 闸门（执行前必须满足）

1. `magic-context-storage` 有可验证的备份（`restic snapshots` 里能找到 `pre-upgrade` 那一条，
   且能列出文件）
2. 已有至少 10 个会话的 baseline 数据，且采集脚本本身不写生产配置
3. `node scripts/pi-doctor.mjs` 在实验组配置下仍然 **0 FAIL**。
   这一条没有例外：实验只**新增** `execute_threshold_tokens` 的按模型分键，
   不动 doctor 钉住的 5 个值（`execute_threshold_percentage` 仍是 60），
   所以任何 FAIL 都是配置写错了，先修好再开始。
   真要改钉住的值，那是实验结束、采纳之后的单独提交（同一提交里同步改
   `scripts/pi-doctor.mjs` 的 `PINNED_MC` 与 `AGENTS.md`），不是实验期间的事
4. 有明确回滚人：删掉 `execute_threshold_tokens` 整块、确认 `execute_threshold_percentage: 60`
   仍在、重启 Pi

## 回滚

```bash
set -euo pipefail
cd ~/.pi/agent
# 任何一步失败就停：旧版没有 set -e，`git checkout` 返回 8 或 `cp` 返回 9 之后整块仍会继续清理日志
# 并退出 0——回滚实际上没做成，但看起来是成功的。
# 不用 `git checkout --`：与 docs/pi-upgrade.md 同一条规则，显式从已提交的 HEAD 恢复（索引可能已暂存实验配置）。
git restore --source=HEAD -- magic-context-config/cortexkit/magic-context.jsonc
SRC=magic-context-config/cortexkit/magic-context.jsonc
DST=~/.config/cortexkit/magic-context.jsonc
# 本机两处可能是同一个 inode（用 `test -ef` 判断）：直接 `cp SRC DST` 会得到
# `cp: '…' 与 '…' 为同一文件` 并退出 1。先判同文件，是就不用拷（上面 git restore 会重建文件、断开硬链，
# 但 restore 没实际改动时两处仍是同一个 inode）。
if [ "$SRC" -ef "$DST" ]; then
  echo "$SRC 与 $DST 是同一个文件，无需复制"
else
  cp -- "$SRC" "$DST"
fi
# 重启 Pi；如果数据库被迁移，用实验前的 snapshot 还原 magic-context-storage
rm -f ~/.pi/agent/tmp/mc-experiment-*.log
```

## 与参照实现（akis-pi）的差异

1. **保留中文召回与 Dreamer**：参照实现把两者都关了，本机依赖它们。
2. **只 A/B 绝对阈值**：不引入参照实现的三阈值组合。
3. **不改注入预算**：16k 是本机实测够用的值，省 token 不该从这里省。
