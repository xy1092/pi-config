# web-search 配置的合法值与生效时机

`web-search.json` 由 `pi-web-access` 在 **加载时校验**，写错的值不是"降级"而是直接抛错，
`web_search`/`fetch_content` 会在该进程里不可用。本文件记录本机已装版本的实际约束，
改之前先看这里。当前安装：`pi-web-access@0.44.0`（`settings.json` 的 `packages`）。

## searchRouting.fallbackOn 的合法值

0.44.0 只接受这五个值（`npm/node_modules/pi-web-access/gemini-search.ts:123`，
打包产物 `dist/index.js:17694` 同值）：

- `transient`：临时错误（超时、5xx）
- `quota`：配额/额度耗尽
- `network`：网络不可达
- `invalid-response`：返回格式不可用
- `unsupported`：provider 不支持该请求

不在这五个里的值会让配置加载直接失败，报错原文：

```
searchRouting.fallbackOn in <path> may only contain transient, quota, network, invalid-response, or unsupported
```

`fallbackOn` 还必须是**非空数组**（空数组报 `must be a non-empty array`）。
`unsupported` 与"404/405/501 视为不支持"的策略相关（README 的 fallback 一节），
不要把它和 `invalid-response` 混用。

## searchRouting.providers 的合法值

0.44.0 的 provider 全集是 `RESOLVED_SEARCH_PROVIDERS`（`gemini-search.ts:55`，39 个：
openai, brave, parallel, parallel-mcp, tinyfish, search1api, searchinfinity, querit,
tavily, you, firecrawl, jina, searxng, degoog, duckduckgo, perplexity, gemini, kimi, exa,
serpdive, kagi, ollama, anysearch, xai, mistral, brightdata, serpbase, serpapi, serper,
serply, valyu, bocha, xcrawl, baizhi, zai, keenable, ceramic, deepseek, linkup）。

在 0.44.0 里，`providers` 里的未知名字和**重复名字**同样抛错
（`normalizeResolvedProviderList`：`contains an invalid provider` /
`must not contain duplicates`），不是静默忽略。doctor 对未知 provider 只报 WARN，
是因为新版本可能新增名字；但按 0.44.0 的实际行为，它等价于启动即坏。

## 当前配置

`web-search.json`（`workflow: none`，即不跑 search→curator 的流水线）：

- `searchRouting.providers`: `["exa", "anysearch", "duckduckgo"]`
- `searchRouting.fallbackOn`: `["transient", "quota", "network", "invalid-response"]`
- 未设 `searchProvider`：路由生效（设了 `searchProvider` 后 `getConfiguredSearchRouting()`
  返回 `undefined`，整套 `searchRouting` 变成死配置，这也是 doctor 把非法 routing 降级成 WARN 的原因）
- `fetchRouting.providers`: `["http", "jina"]`，`allowRemoteHostedProviders: true`
- `ssrf.allowRanges`: `["198.18.0.0/16"]`（本机 fake-IP 段）

本机没有 brave / bocha / gemini / openai 的搜索凭据，也没有启用 0.44.0 之外的任何 fallback 值。

## 改完要重启 Pi

`gemini-search.ts` 用模块级缓存（`let cachedSearchConfig`）只在**首次用到时读一次**
`web-search.json`；README 在多个配置小节都写明 "Reload Pi after changing configuration"。
所以改 `searchRouting`（或任何影响工具注册的键）之后：

1. 保存 `web-search.json`
2. 退出所有 Pi 会话
3. 重新启动 Pi

`/reload` 会重建扩展运行时（Pi 文档 `docs/extensions.md` 的 reload 流程图：`/reload`
→ `session_shutdown` → 加载新扩展运行时），理论上会清掉该缓存；但本机**没有实测**过
`/reload` 对 npm 包这条加载路径是否重新 `import`，所以按"重启为准"执行，不要用
`/reload` 验证路由改动。

## 升级到 0.47.0 的前置条件

评审笔记提到 0.47.0 新增 `empty`（空结果回退）与 `domain-miss`（域名未覆盖）两个
fallback 值。这一点**在本机无法离线核实**（装的是 0.44.0，`CHANGELOG.md` 最新条目就是
0.44.0），所以升级按下面顺序做，不要先改配置：

1. 升级 `packages` 里的 `pi-web-access` 版本，先不动 `web-search.json`
2. 从新版本源码重新提取两份清单：`VALID_ROUTING_KINDS` 与 `RESOLVED_SEARCH_PROVIDERS`
   （`grep -n "VALID_ROUTING_KINDS =" -A2 <pkg>/dist/index.js`），确认 `empty`/`domain-miss`
   真的在列表里
3. 再改 `fallbackOn`，并用 `node scripts/pi-doctor.mjs` 的 `web-search fallbackOn` 项复核
   （doctor 直接从已装源码读合法集，不是硬编码）
4. 在本机 fake-IP（`198.18.0.0/16`）与 `ssrf.allowRanges` 下跑一次真实 `web_search`
5. 回滚：把 `packages` 里的版本号改回去 + 重启 Pi（`web-search.json` 一并回滚）

## 相关检查

```bash
node scripts/pi-doctor.mjs | grep -E "web-search"
# PASS  web-search fallbackOn   transient, quota, network, invalid-response (all valid in 0.44.0)
# PASS  web-search providers    exa -> anysearch -> duckduckgo (all known to 0.44.0)
```

doctor 的允许值是从**已装包源码**里读的，升级后不需要改 doctor。
