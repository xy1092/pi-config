# Magpie Hub / 生图 / Classifier 接入条件（草案，未接入）

本文件只写接入条件与闸门，**不写生产配置、不重启服务、不建 mcp.json**。
现状：Magpie 在本机 `127.0.0.1:3425`，`models.json` 的 `providers.magpie.baseUrl`
是 `http://127.0.0.1:3425/v1`（48 个模型），`~/.pi/agent/mcp.json` **不存在**，
所以 Hub 工具与生图都没有进入 Pi 的工具面。

## 已实测的事实（评审证据，不是猜测）

| 接口 | 结果 | 证据 |
|---|---|---|
| Hub MCP `POST /mcp/magpie/hub/pi` `tools/list` | HTTP 200，`{"result":{"tools":[]}}` | `exp-magpie-fetch.json` |
| 生图 MCP `magpie mcp image`（stdio） | `initialize` 正常，`tools/list` 返回 `generate_image`、`generate_video`、`generation_result` | `exp-magpie-stdio.json` |
| 协议版本 | 服务端回 `2025-06-18`，请求是 `2024-11-05`；Pi 客户端是否接受未验证 | 同上 |
| 工具描述 | 提示未配置默认图像/视频模型 | 同上 |
| `tools/call` | 未调用；没有生成过任何图像/视频 | 同上 |

上表“证据”列引的 `exp-*.json` / `exp-*.md` 都是**仓库外**的实测产物，在
`/home/xy/tmp/akis-pi-review/`；它们不在 `~/.pi/agent` 仓库里，也不在任何提交里，
复验时到那个目录读（本仓库只保存引用的结论）。

结论：**发现工具 ≠ 有能力**。Hub 目前是空的，生图是"工具在、模型没配"。

## A. Hub 工具

### 前置验证

1. 在 Magpie UI 里确认 Hub 暴露了哪些工具（当前 `tools/list` 为空，说明要么没开、
   要么被请求头过滤；两种都可能，无法从空结果反推）
2. 用同一份请求做对照：`node` + `fetch`（带 `Sec-Fetch-Mode: cors`）与 curl，
   确认空结果是配置问题还是头过滤问题；`curl` 在无交互会话里会被审批拦，
   只能在有人工确认的会话里跑
3. 拿到的工具清单与 `pi-web-access` 的功能逐条对比（`web_search`/`fetch_content`/
   `get_search_content`/`source_check` 已覆盖搜索与抓取）

### 接入判据

- 有**独有能力**（例如带登录态的抓取、平台专属 API）→ 才值得接入
- 只有与 `pi-web-access` 重叠的能力 → 不接入（两套搜索路由会让 doctor 与审批都变复杂）
- 接入必须：`mcp.json` 只增量合并 `mcpServers`、不动既有 server、写明 `description`、
  接入后跑 `node scripts/pi-doctor.mjs`（当前 `mcp.json` 是 WARN，接入后应变 PASS）
- 回滚：删 `mcp.json`（或删对应 server 段）+ 重启 Pi

## B. 生图 / 生视频

### 前置验证

1. **模型配置**：生图 MCP 的 `tools/list` 已能列出工具，但描述里写未配置默认模型。
   先确认 Magpie 侧配好默认图像/视频模型，并测一次真实 `tools/call`（当前从没调过）
2. **数据外发**：提示词、参考图会发到哪个上游服务？是否离开本机？落盘位置在哪？
   这一项必须在接入前写成一句话结论，不接受"应该不会"
3. **费用**：每张图/每段视频的计费方式与限额
4. **审批策略**：生图会把项目内容写进提示词，默认必须人工确认，不做自动放行

### 接入步骤（条件满足后）

1. 写 `~/.pi/agent/mcp.json`（只加一个 server，命令用绝对路径）：

   ```json
   {
     "mcpServers": {
       "magpie-image": {
         "command": "/run/current-system/sw/bin/magpie",
         "args": ["mcp", "image"],
         "description": "Magpie 生图/生视频（stdin-stdout MCP）"
       }
     }
   }
   ```

2. 规则加在 `extensions/pi-approval/index.ts` 的 `classify()` 里，不是 `config.json`：
   `config.json` 只有 `mode`、`allowedWriteRoots`、`judge` 这类参数，没有「按工具配置」的规则表。
   未列名的工具在 `classify()` 末尾统一落到 `ask`（“未知或具有外部副作用的工具”），
   所以接入前先想清楚三个工具名该落在哪个分支。**当前持久 `mode` 是 `full`，`full` 下
   `classify()` 与 judge 都不会执行**，这条规则只有在切到 `smart`/`auto`/`manual` 时才有意义。
3. 验证：`pi mcp list` 能看到 `magpie-image`；在有 UI 的会话里生成一张测试图，
   确认审批弹窗与产物路径
4. 回滚：删 `mcp.json` 里的该 server + 重启 Pi（已生成的图片留在 Magpie 侧，不动）

### 与生图相关的残留风险

- 协议版本 `2025-06-18` 与 Pi 客户端的握手兼容性未验证；接错版本的表现可能是
  "工具列表为空"而不是报错
- 生图可能把提示词写进 Magpie 的服务端日志；日志位置与保留期未知

## C. Classifier（System One 分类）

### 前置验证

1. 以参照实现为准，别沿用评审笔记里的 `POST /v1/classify`：`modules/magpie/magpie.ts`
   的分支走 `typesafe-system-one`（注释里的端点是 `/v1/systemone`），注册的是
   `type:"classifier"` 的 provider（`magpie-systemone`），不是普通对话模型。
   本机 `models.json` 只用了 `/v1` 的对话接口，**没有任何证据**表明 magpie 0.1.4408
   暴露 `/v1/classify`；先读那份注册代码，再决定要不要试 `/v1/systemone`，
   404/501 就直接否掉。
2. 评估需求：本机的分类需求（项目归档、笔记标签、任务优先级）能否用现有 Pi 会话 +
   一个 codemode 脚本完成？如果答案是"能"，就不接入
3. 若接口存在：确认是否支持批量、流式、自定义类别、结果是否稳定可复现

### 接入判据

- 接口存在 且 现有方案明显更差 才接入
- 接入方式：新扩展 `extensions/magpie-classifier.ts` 注册一个工具；若真要注册 provider，
  用 Pi 1.5.2 的 `pi.registerProvider()`（`docs/extensions.md`），**不要**照抄评审笔记里的
  `event.providers.push(...)` —— 本机 Pi 没有这个扩展点
- 审批：分类请求也要走 `pi-approval`（联网即需确认），不允许静默外发
- 回滚：删该扩展文件 + 从 `settings.json` 的 `extensions` 移除 + 重启 Pi

## 决策记录

| 模块 | 是否接入 | 理由 | 时间 |
|---|---|---|---|
| Hub 工具 | 否（暂） | `tools/list` 为空，且与本机 `pi-web-access` 能力重叠 | - |
| 生图/生视频 | 否（暂） | 未配置默认模型、未测 `tools/call`、数据外发未评估 | - |
| Classifier | 否（暂） | 端点是否存在未证实，需求可用现有方案满足 | - |

任何一项要改成"是"，先在同一张表里补上证据列（命令 + 输出摘要 + 日期），再动手。
