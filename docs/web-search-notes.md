# web-search 配置的合法值与生效时机

`web-search.json` 由 `pi-web-access` 在 **加载时校验**，写错的值不是"降级"而是直接抛错，
`web_search`/`fetch_content` 会在该进程里不可用。本文件记录本机已装版本的实际约束，
改之前先看这里。当前安装：`pi-web-access@0.48.0`（`settings.json` 的 `packages`）。
2026-11-22 已逐包升级验收：doctor 的 web-search 三项 PASS；从生产安装目录原样复制的源码通过
`empty`/`domain-miss` × provider 省略/auto 四场景（合成 fetch）。生产 `fallbackOn` 已启用 `empty` 与 `domain-miss`（2026-11-22 升级到 0.48.0 后开启，
 doctor 校验为合法值）；配置见下方「当前配置」。以下源码行号与五值限制是 **0.44.0 的历史取证**，
0.48.0 的合法集合额外包含 `empty`、`domain-miss`，以已装源码和 doctor 为准。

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
`must not contain duplicates`），不是静默忽略。doctor 对未知 provider 直接报 FAIL：
新版本可能新增名字，但那属于升级后重新取值的事；在**已装**的 0.44.0 上它就是加载即坏。

校验顺序也是源码写定的（`normalizeResolvedProviderList`，`gemini-search.ts:225-241`）：
每个元素**先看类型**（非字符串归一成 `""`，随后按非法 provider 抛错），**再** `trim().toLowerCase()`
后比对名单与已见过的名字。所以 `["exa", " ExA "]` 是重复（同一个 provider 写了两遍），
`[["exa"]]` 是类型错（旧 doctor 用 `String(["exa"]) === "exa"` 把它放过了）。空串与纯空白同理。
doctor 现在按同一顺序逐项校验，报第一个错而不是笼统地说“名单不对”。

## `searchProvider` / `useCurrentModel` 不构成旁路

这一点曾被写错（说「设了 `searchProvider` 后 `searchRouting` 变成死配置，所以非法值只算 WARN」）。
0.44.0 的实际代码（`npm/node_modules/pi-web-access/gemini-search.ts`）是：

- `getSearchConfig()`（`gemini-search.ts:135`）读文件后按源码顺序执行：
  `:164` 先 `normalizeSearchProviderSelection(raw.searchProvider ?? raw.provider, …)`，
  `:165` 才做 `normalizeSearchRouting(raw.searchRouting)`。两行是**顺序执行、互不跳过**：
  `searchProvider` 归一化成功不会跳过后面的 `searchRouting` 校验（反过来也一样，
  `searchRouting` 抛错时 `searchProvider` 那一行已经跑过了）。
  但不是“两行互不短路”：`:164` 自己抛错时 `:165` 根本不会执行，报错里就只有第一处。
  实测（把 `searchProvider` 写成 `["exa", "ExA"]`，同时把 `searchRouting.providers`
  写成未知名字）：只得到 `provider in … must not contain duplicates: exa`，
  `searchRouting` 那处不被报到。所以顺序也是排错顺序：先修 `searchProvider`，再看 `searchRouting`。
  `normalizeSearchRouting`（`:185`）对 `fallbackOn`（`:196-202`）、`providers`（`:190` →
  `normalizeResolvedProviderList`）与 `useCurrentModel`（`:191-193`）的每个非法值**直接 `throw`**；
- `searchProviderConfigured` 只影响 `getConfiguredSearchRouting()`（`:214`）：它返回
  `undefined` 表示「调用时不要用配置里的 routing」，与「要不要校验」无关；
- `useCurrentModel` 只在 `provider === "openai"` 时决定走不走 `searchWithCurrentModelOpenAI`
  （`:654`、`:402`），同样不跳过校验。

所以非法 `fallbackOn`、未知 provider、非布尔的 `useCurrentModel`
无论有没有 `searchProvider` 都是**加载失败**，doctor 一律报 FAIL。

下面这些结论可以用已装包复跑（`node` 24 的 type stripping 不处理 `node_modules` 下的 `.ts`，
所以先把包整体拷到 `node_modules` 之外再 `import`；导出函数的入口是 `getConfiguredSearchRouting()`，
它内部就会跑完整段 `getSearchConfig()`）：

```bash
TMP=$(mktemp -d "$HOME/tmp/web-search-probe.XXXXXX")
cp -a ~/.pi/agent/npm/node_modules/pi-web-access "$TMP/pkg"
mkdir -p "$TMP/agent"
printf '%s\n' '{"searchProvider": ["exa", "ExA"], "searchRouting": {"providers": ["nope"], "fallbackOn": ["transient"]}}' > "$TMP/agent/web-search.json"
PI_CODING_AGENT_DIR="$TMP/agent" node --input-type=module -e "
  const mod = await import('$TMP/pkg/gemini-search.ts');
  try { console.log('no throw:', JSON.stringify(mod.getConfiguredSearchRouting())); }
  catch (e) { console.log('threw:', e.message); }
"
# threw: provider in …/web-search.json must not contain duplicates: exa
rm -rf "$TMP"
```

换成 `"searchProvider": "exa"` 再跑同一条命令，报错就变成
`searchRouting.providers in … contains an invalid provider: nope`，
这就是“`searchProvider` 合法不跳过后面的 routing 校验”的那半句。

## 当前配置

`web-search.json`（`workflow: none`，即不跑 search→curator 的流水线）：

- `searchRouting.providers`: `["exa", "anysearch", "duckduckgo"]`
- `searchRouting.fallbackOn`: `["transient", "quota", "network", "invalid-response", "empty", "domain-miss"]`
- 未设 `searchProvider`：`searchProvider` 只决定「用不用配置里的 routing」
  （设了之后 `getConfiguredSearchRouting()` 返回 `undefined`），**不影响校验**：
  doctor 无条件校验 `searchRouting`，非法值一律 FAIL
- `fetchRouting.providers`: `["http", "jina"]`，`allowRemoteHostedProviders: true`
- `ssrf.allowRanges`: `["198.18.0.0/16"]`（本机 fake-IP 段）

本机没有 brave / bocha / gemini / openai 的搜索凭据，生产尚未启用新增的 `empty`/`domain-miss`。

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
# PASS  web-search useCurrentModel  unset; it only affects provider eligibility, never validation
# PASS  web-search fallbackOn       transient, quota, network, invalid-response, empty, domain-miss (all valid in 0.48.0)
# PASS  web-search providers        exa -> anysearch -> duckduckgo (all known to 0.44.0)
```

注意 `web-search.json` 是**严格 JSON**（0.44.0 用 `JSON.parse`），尾逗号不是 JSONC 而是加载失败；
根值必须是对象。doctor 已用严格解析，尾逗号/数组根都是 FAIL。

doctor 的允许值是从**已装包源码**里读的，升级后不需要改 doctor。

## G6 隔离评估历史：0.48.0 已验证可行（2026-11-22，早于本次生产升级）

**以下为升级前记录。** `timeout 30 npm view pi-web-access versions --json` 返回版本含 `0.45.0`–`0.48.0`。
生产仍是 **0.44.0**；它在 `gemini-search.ts:185-201` 拒绝 `empty`/`domain-miss`。
本轮只在 `~/tmp/g6-web-eval` 安装评估 0.48.0，未改生产包与 web-search.json。
0.48.0 要求 Node >=22.19.0（本次 Node v24.21.0），使用当前 provider 名与配置的子集可加载。

可重跑夹具（提取 npm 发布源码，依赖使用隔离安装；Node 不在 node_modules 内剥离 TS）：

```bash
set -euo pipefail
EVAL="$HOME/tmp/pi-web-access-0.48.0"
mkdir -p "$EVAL"
cd "$EVAL"
timeout 60 npm pack pi-web-access@0.48.0 --ignore-scripts --silent
tar xf pi-web-access-0.48.0.tgz
timeout 120 npm install --prefix install --ignore-scripts --omit=optional --no-audit --no-fund pi-web-access@0.48.0
test -e package/node_modules || ln -s "$EVAL/install/node_modules" package/node_modules
cd "$HOME/.pi/agent"
timeout 30 node scripts/pi-web-access-eval.mjs --package-dir "$EVAL/package"
```

夹具加载发布包的真实 `gemini-search.ts` 与各 provider 模块，fetch 全部拦截为合成响应；
不修改路由逻辑、不发送公网查询、不读取真实凭据或 Cookie。
本机记录（命令为 `--package-dir /home/xy/tmp/g6-web-eval/package`）：

| 场景 | provider 参数 | 实际顺序 | 结果 |
|---|---|---|---|
| empty | 省略 | exa → brave | brave，1 条 |
| empty | auto | exa → brave | brave，1 条 |
| domain-miss | 省略 | exa → brave | brave，1 条 |
| domain-miss | auto | exa → brave | brave，1 条 |

输出首行 `PASS 0.48.0 accepts empty/domain-miss`，四行均 `resultProvider=brave, results=1`。
升级方案（尚未执行）：保存 0.44.0 包目录与 web-search.json →
`pi install npm:pi-web-access@0.48.0` → 在现有 fallbackOn 追加 `empty`、`domain-miss`，
保持 exa→anysearch→duckduckgo、不增加 searchProvider/provider 固定值 → 新起 Pi → doctor →
在本机 fake-IP 网段下做真实查询验收（工具加载、空结果、域名过滤、HTTP/Jina 正文抓取）。
本夹具使用 exa→brave 是为了确定合成结果，不是建议更换生产渠道。

回滚：`pi install npm:pi-web-access@0.44.0`，同时恢复原 web-search.json（去掉两个新 fallbackOn），
新起 Pi，再跑 doctor。若包重装失败，用此前保存的整包目录恢复，核对版本及 dist 加载。
仅回退包而保留新条件会让 0.44.0 配置加载失败。

目前替代办法：遇到空结果或指定域名没有命中，显式再调用 `web_search`，将 provider 换为
`anysearch` 或 `duckduckgo`；记录渠道和查询，不把人工重试称为自动回退。
公网召回质量、当前代理网段、dist 在 Pi 内加载与生产全链路兼容性未通过本夹具证明，
所以状态是“已验证可行 + 未升级”，生产升级仍待决定。
