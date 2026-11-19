# Pi 成熟工具与新颖设计筛选（2026-11-15）

## 范围

三个 ecosystem-researcher 子代理，全部显式指定 magpie/auto/deepseek-v4.1-flash。分别调研浏览器与可视化审阅、代码与Nix维护、文档取证。未安装候选、未修改运行配置。

筛选标准：采用规模是通用方案入围条件，但stars/下载不等于用户数；结合外部集成、独立实践、维护与测试、负面反馈、实际环境适配。主会话核对官方README/文档；GitHub API二次查询遇到403 rate limit，未重试绕过。下列规模数字为子代理2026-11-15抓取快照，非主会话二次确认。

## 收束结果

| 项目 | Stars约数（子代理快照） | 采用/质量依据 | 结论 |
|---|---:|---|---|
| ast-grep | 16.6k | 发行版打包、CodeRabbit规则生态、独立agent实践、Rust测试/CI | 优先试用结构搜索；无需常驻服务。支持语法不等于语义调用图。 |
| Playwright CLI | 15.2k | Microsoft维护、官方coding-agent文档、独立截图/录屏实践、CI | 优先试用网页交互与验收。底层成熟但CLI仍0.1.x，需验证NixOS浏览器路径。 |
| pdfplumber | 10.9k | LangChain集成、真实PDF测试样本、长期使用生态 | 优先试用页码/字符坐标/表格定位，和已有PyMuPDF比较，保留各自优势。 |
| Chrome DevTools MCP | 56.6k | Chrome团队维护、官方agent集成、独立使用讨论、内存测试CI | 深度网页性能/网络/内存调试按需用，避免全量工具常驻。 |
| Docling | 70.6k | 企业与框架集成、多贡献者、较完整测试体系 | 复杂文档按需评估，不承诺本机速度/内存或中文表格准确率。 |
| MarkItDown | 195k | Microsoft项目、格式测试、独立使用讨论 | 普通Office转Markdown备用；不是高保真转换或可靠PDF表格解法。 |
| difftastic | 26.2k | 发行版打包、长期社区使用、测试CI | 可选辅助审阅，不替代git diff，尤其关注Python缩进与性能边界。 |

Plannotator保留上一轮“计划/diff批注候选”定位，与网页UI运行结果验收不同。其单个高内存issue不是普遍内存占用结论。

## 新颖设计参考

1. Playwright CLI的show --annotate：在实际页面上审阅与标注，配截图/录屏作为验收产物。与用户反复校验UI效果的习惯匹配。不是Quickshell原生桌面测试工具。
2. Google LangExtract的原文区间与HTML高亮审阅：适合借鉴到资料补库，不必安装整个框架。原文命中仅证明来源存在，不证明字段属于正确学校/专业/年份；上下文与表格归属仍须核查。
3. agent-browser的短CLI+持久会话+版本匹配skills值得参考。子代理因项目年轻与issue数多给出过强负面判断，主会话不采纳：这些指标不能证明质量差或采用不足。本轮不优先是因与Playwright候选重叠、缺少对用户的额外收益证据。
4. Nima结构化修改Nix并保留排版的思路可参考；alpha阶段不替换现有编辑流程。

## 主会话纠正

- 不将TEDS 0.505解释为“仅50%表格正确”；这是特定数据集上的结构相似度指标。
- 不把第三方文档基准的耗时、峰值内存外推成本机保证，也不称pdfplumber“16GiB无压力”。
- 不把CLI说成零提示/零资源成本；它仅不必增加模型工具schema，仍需要命令说明和运行资源。
- Playwright CLI当前官方README要求Node20+，不同于子代理依据package engines给的18+；使用前按具体版本核对。
- ast-grep不是唯一可用导航方法，不提供LSP语义级引用保证；nixpkgs#版本取决于实际解析输入，不能由另一份flake.lock推断。
- nixos-rebuild build只能验证构建，不保证QML运行时缺文件、输入法恢复或桌面外观正确；diff-closures展示闭包变化，仍需服务/界面验收。
- 不因暂时不登录的调研约束就排除将来使用LLM API；LangExtract仅借鉴是为了降低重复依赖与中文对齐适配成本。
- 对已有PyMuPDF先比较再补pdfplumber；无需重复所有提取能力。

## 最小验证方案（尚未执行）

- 结构搜索：选一个TS跨行调用、Python参数模式和Nix属性模式，比较rg与ast-grep定位准确性和操作次数。
- 网页验收：固定本地页面，完成交互、截图与一次失败诊断，记录NixOS启动/清理/内存表现。
- PDF：各选有文本层、合并表头、扫描页样本，核对字段归属、页码与bbox，比较已有提取工具和pdfplumber；确有缺口再试Docling。
- 任一候选净收益未证明，不加入全局配置。

## 官方来源

https://github.com/microsoft/playwright-cli
https://playwright.dev/docs/getting-started-cli
https://github.com/ChromeDevTools/chrome-devtools-mcp
https://github.com/ast-grep/ast-grep
https://github.com/coderabbitai/ast-grep-essentials
https://github.com/jsvine/pdfplumber
https://docling-project.github.io/docling/concepts/docling_document/
https://github.com/microsoft/markitdown
https://github.com/google/langextract
https://github.com/Wilfred/difftastic

社区获取范围：子代理主要取得GitHub、HN及官方文档；X/Reddit本轮正文获取有限，不代表全面舆情调研。子代理报告中的下载量不纳入最终用户数判断。
