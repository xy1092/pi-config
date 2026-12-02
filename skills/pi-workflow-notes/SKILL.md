---
name: pi-workflow-notes
description: 写 pi-subagents 多步骤 workflow（options.script 脚本、并行派工、子代理提问回话）之前必读：本机 5 角色的能力边界、可用的 magpie 模型档位，以及踩过的坑。
---

# pi-workflow-notes（本机 5 角色版）

吸收自 [akis-pi](https://github.com/AkiR1n/akis-pi) 的 workflow notes 技能，按本机 `pi-subagents` 0.90.0、5 个通用角色与 magpie 分档改写。

## 1. 脚本怎么传

`subagent({ workflow: true })` 依赖同一条回复里的 ```js workflow 代码块；部分宿主上代码块到不了会话。稳妥做法是把脚本源码放进 `options: { script: "..." }`，其他字段不变：

```
subagent({ options: { script: "return runs.all([{key:'a',agent:'explore',task:'...'}])" } })
```

`options.script` 与顶层 `workflow` 互斥（同时给会报 `options.script replaces workflow`），脚本文件的写法是 `workflow: "./path/to/script.js"`。合法 `options` 键以 `subagent({ action: "guide", options: { topic: "tool-reference" } })` 为准，写错键会直接 `unknown options key`。

## 2. 脚本里禁用模板插值

`${...}` 写在 JSON 字符串参数里会触发 `Unexpected token`。拼提示词用数组 `.join('\n')`，子任务输出用 `String(run.output)` 拼接，不要在脚本里写反引号插值。

## 3. 5 个角色的能力边界

| 角色 | 能做什么 | 不能做什么 |
| --- | --- | --- |
| `explore` | 读工具 + `web_search`/`fetch_content` | 没有 shell，跑不了命令、写不了文件 |
| `implement` | 写文件 + `exec_command`/`pty_session`/`write_stdin` + 联网 | 不 push、不动项目外路径 |
| `analyze` | `exec_command`/`pty_session` + 联网，做取证与架构方案 | 只读靠纪律：不写文件，没有 `write_stdin` |
| `review` | 同 `analyze`，输出唯一一行 `VERDICT: PASS\|FAIL\|BLOCKED` | 同上；不写文件、不提设计意见 |
| `lead` | `implement` 全部工具 + `subagent`，可再派 `implement`/`explore` | 嵌套深度上限 2，别为单任务套一层 |

命令行一律是 `exec_command`（长任务返回 `session_id`，轮询用 `pty_session`，交互输入才行 `write_stdin`），不再是旧文档里的 `bash`。**需要复跑命令做验收就用 `review`；需要写文件只能用 `implement`/`lead`。**

## 4. 模型分档

角色文件里不写 `model:`，档位唯一来源是 `settings.json` 的 `subagents.agentOverrides`（`defaultModel` 兜底）：

- `explore`/`implement` → `magpie/auto/deepseek-v4.1-flash`（便宜快）
- `analyze` → `magpie/auto/deepseek-v4-pro`（强推理，只读取证）
- `review`/`lead` → `magpie/group/gpt6.2sol`（验收与带队）

常驻角色**不绑**最强档。同一验收范围连续两次 FAIL 的熔断场景，在调用上显式写 `model: "magpie/group/gpt6.2"` 派一次 `implement` 修完，再由 `review` 独立复核。

## 5. modelResponseAliases

若供应商返回的响应模型名与请求 id 不一致，子代理会以 `model_verification_failed` 拒绝启动。需要独立核实后，在 `~/.pi/agent/extensions/subagent/config.json` 里写 `modelResponseAliases`：键是**不带 thinking 后缀**的 `provider/model`，值是可接受的观测响应 id 数组（例如 `{"magpie/group/gpt6.2sol": ["magpie/group/gpt6.2-sol"]}`）。它只改校验，不改发出去的请求；**改完要重启 Pi**，且只影响新的 run（resume 的 run 沿用启动时的声明）。

## 6. 并行

`await runs.all([...])` / `Promise.all` 只用于互不写同一文件的任务。并行派发多个 `implement` 写者时**必须**逐项传 `worktree: true`（`pi-subagents` 用它隔离受管 git worktree），同一 worktree 只允许一个写者。也可以顶层 `{ workflow: true, worktree: true }` 让每个子项默认隔离，再用 `worktree: false` 单独豁免。

## 7. 子代理提问与完成通知

子代理的提问以 supervisor request 回到主会话，用 `subagent_supervisor({ action: "reply", replyTo, message })` 回答；不回复它会一直等，`action: "pending"` 可查未决请求。异步 run 结束会自动唤醒主会话，结果路径在通知里，不要 sleep 或轮询。

## 8. 本机沙箱与门禁（会直接影响派工）

子代理里的 `exec_command` 走 `bwrap` 沙箱 + `pi-permission-system` 门禁：`~/.pi/agent`、`/etc/nixos` 只读，`/mnt` 不可见，无 UI 时高危命令 fail-closed。所以「让子代理去改配置」这类任务在沙箱里跑不通——配置改动交主会话（宿主 `edit`/`write`），子代理只做验证与取证。
