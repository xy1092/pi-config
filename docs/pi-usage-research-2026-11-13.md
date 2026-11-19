# Pi 日常使用回顾与生态调研（2026-11-13）

## 范围与证据

主会话核对本地 settings.json、model-switch.ts、pi-audit-2026-11-13.md、agent-lab 的 README/candidate 验收与试用文档，并抽样读取近期用户消息。三个网络调研子代理均指定 magpie/auto/deepseek-v4.1-flash；分别覆盖 X、Reddit、官方生态与本地适配。

最近 2026-11-07 起命名的 home 会话有46份，包含测试与当前会话；记录中 bash 1930次、read 270次、edit 154次、subagent工具96次。不是全部项目统计，不是独立任务数，也不能把错误标志当任务失败率。

近期明确偏好：单一主Pi入口、减少主工具暴露面、子代理进度可见、候选先试用不覆盖。常见任务为NixOS/桌面/网络维护、agent配置、资料调研补库及PPT。

## 优先优化

1. 先比较同一任务在现用配置与已有agent-lab候选中的完成情况。候选给主Pi增加四个task工具，不提供全局工具瘦身；v1 Leader与candidate是不同入口。不要把“工具更少”“操作权限更少”“操作系统隔离”混为一谈。
2. 在独立试用配置中验证pi-subagents新版本。官方0.88.0新增最新progress_update及距今时间、等待监督者期间暂停timeoutMs计时、输出截断不再算成功；0.87.0修复显式provider/id可能选到其他provider的问题。现用0.83.0。替换试用副本里的旧版本，不重复加载两个版本。
3. 常驻核心工具与按任务加载的浏览器/办公工具分开。Pi内置codemode可批处理并过滤输出，但仍有VM/worker开销；其默认on模式不会自动隐藏所有工具，也不替代OS沙箱。subagent及监督通道等model-only工具保持直接调用。启用前验证审批钩子与错误传播。
4. 将频繁动作做成少量prompt模板：配置诊断、资料核查、变更验收；不要每次都触发完整规划/实施/审查流水线。复杂多文件改动才使用角色分工。
5. 模型选择保留任务意图。日常balanced与角色默认路由目前并不统一，但指定WorkBuddy可能是补库账号/成本策略，不应一律改成auto。报告中展示实际模型、provider、任务状态、测试证据与产物。
6. 每周回顾可只统计被用户纠正、重复确认、工具失败类别、子代理重试及实际验收。先形成建议和隔离试验，不自动改生产配置。5个固定任务用同模型/同路由比较耗时、手动干预、成功率、内存；Runta准入阻塞不影响小规模本地比较。

维持已有决定：pi-knowledge空库此前由用户选择保留；不再建议以空库为由关闭。Magic Context不换另一套记忆引擎，不机械降低保真预算。现有备份和Dreamer补丁按已记录边界验收，不重复建设。

## 新候选

### 优先试：Plannotator

浏览器审阅计划、Markdown与git diff，能逐段批注并把意见送回Pi。适用于用户先讨论再实施、最终人工验收的习惯；仅对需要用户审阅的较大方案启用，避免所有小改动再多一层审批。

官方文档有plannotator:session-opened/session-closed事件，可用于Herdr等待审阅标记；这属于可接入能力，本机未接入。

来源：https://github.com/backnotprop/plannotator/blob/main/apps/pi-extension/README.md

官方要求Pi 0.79.1+；推荐Node安全版本22.23.4+/24.22.1+/26.12.1+（Bun 1.4.4+）。试用前核对Pi真实运行时，不能仅看PATH上的node。未安装或实测。

### 按需试：pi-chrome

操作现有Chrome profile、读取console/network、截图、填表。与已有公开搜索/只读Agent Reach相比，新增价值是交互式网页调试与操作。

支持会话授权（默认15分钟）、revoke、默认后台模式；Linux需手动加载浏览器伴随扩展。它拥有较广浏览器权限，loopback bridge不是针对本地恶意进程的安全边界。Niri上未实测。

来源：https://github.com/tianrendong/pi-chrome

pi-browser-harness可作另一候选，但工具很多、作者验证环境偏X11；不建议同时安装两套浏览器控制工具。

### 小范围试：pi-lens或项目诊断命令

价值是让Flash写代码后及时获得类型/LSP诊断。先比较现有项目tsc、lint、测试及nix检查能否覆盖问题，若频繁发生符号定位/诊断盲区再试pi-lens。只启用实际语言，避免额外LSP进程与工具面膨胀。

来源：https://pi.dev/packages/pi-lens

社区有正面体验也有对复杂度和提示开销的批评；未在本机验证性能，不能承诺省token或降低内存。

### 新但尚早：pi-filler

一个filler入口处理DOCX/PDF/PPTX/XLSX，可用于招生目录表格、文档批注读取等。保留ppt-master/pi-powerpoint现有生产工作流，先试读取和搜索样本。

官方明确experimental/pre-1.0，README可能领先已发布npm版本。XLSX操作不需要office suite；Pandoc、LibreOffice、Poppler、pdfgrep、docxquisite按操作需要，并非全部操作都要求全部依赖。文本转换不是无损排版往返。

来源：https://pi.dev/packages/pi-filler
https://gitlab.com/Joao-O-Santos/pi-filler

### 观察：Pi Durable / glimpseui

Pi Durable可用于开发可恢复的长任务宿主；本机已有pi-subagents与agent-lab，不建议直接替换编排层。可借鉴进程退出后不丢任务、避免副作用重复执行的故障测试。
https://earendil.com/posts/pi-durable/

Glimpse可做临时HTML交互窗口。与已有Quickshell/Herdr部分重叠，niri下followCursor限制明显，仅在确需临时图表/表单时试。
https://github.com/HazAT/glimpse

## 不优先引入

- pi-herdsman：Herdr原生编排值得了解，但与现用pi-subagents/agent-lab重叠；社区还有旧任务被重新激活的个别报告，不据此断言当前版本必有同一缺陷。
- pi-intercom：只在独立Pi会话间传话有需求时考虑；现用pi-subagents已有父子监督通道。
- 第二套记忆、压缩、审批或沙箱扩展：需要证明确有缺口，否则维护成本增加。
- 旧pi-telegram：调研发现旧包名依赖与兼容issue，未实跑，不当作即装即用推荐。

## 社区来源与可见性

Reddit直连未取得完整页面；子代理经搜索缓存取得部分帖子正文及前5–10条评论，未读取全部评论。可参考：
- https://www.reddit.com/r/PiCodingAgent/comments/1woif1b/i_built_pi_herdsman_for_async_subagents_with/
- https://www.reddit.com/r/PiCodingAgent/comments/1wogo23/has_anyone_tried_piintercom/
- https://www.reddit.com/r/PiCodingAgent/comments/1uibcp0/pitelegram_extension_built_by_badlogic_himself/

X可用原文非常有限，主要是Pi Durable官方帖及公开缓存/镜像，不构成全平台口碑调查：
- https://x.com/pidotdev/status/2112910333744431146

主会话另行抓取并核对pi-subagents官方CHANGELOG、Plannotator与pi-chrome README、pi-filler包页，以及本地Pi完整codemode文档。
https://github.com/nicobailon/pi-subagents/blob/main/CHANGELOG.md

## 本轮变更

仅为本次联网委派新增只读角色 ~/.pi/agent/agents/ecosystem-researcher.md，并保存本报告。没有安装候选包、升级Pi、修改生产settings、系统switch或改写现有角色模型。所有工具建议均未完成本机兼容性实测。
