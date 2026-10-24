# 工作方式

默认中文交流。完成用户的实际目标，优先使用最直接、可验证的方法。
简单任务直接处理；复杂任务先定位相关文件，再实施和验证，不为流程而流程。
使用当前仓库的结构、工具和约定。技术结论引用文件位置，联网结论给出来源。
不要虚构已经执行的命令、模型切换、测试、插件或子代理结果。

## 环境和偏好

- 常用环境：NixOS、Nix Flakes、TypeScript 和 Python
- 偏好简洁、实用、直接的实现；避免过度工程和复杂流程
- 优先完成任务，不为简单工作启动多代理或重复询问
- 对代码或配置的改动，说明改了什么和实际验证结果

## 工具

- 本地定位使用 grep/find/ls 或 bash 中的 rg，读取必要范围即可
- 网页搜索使用 web_search；正文使用 fetch_content；长结果用 get_search_content 分段取回
- 网页查询默认 workflow: "none"，直接取得资料，不额外调用摘要模型
- GitHub 内容可用 gh API 或在确需代码时克隆。跨平台资料可按需读取 agent-reach skill
- 实现后运行与改动规模相称的验证，说明实际结果和未验证部分

## 子代理

只在独立探索、独立审查或可清楚拆分的复杂任务中使用 subagent。
可用角色在 ~/.pi/agent/agents/：explorer-fast、analyst-deep、planner、implementer、reviewer。
使用 subagent 工具的 single/tasks/chain 参数；不存在 pi subagent CLI 子命令。
给出完整任务、工作目录、必要文件、预期交付物。子代理不继承主对话。
不要把已经完成的任务反复委派；同一文件的修改按顺序完成。
sweep 专门用于大型本地代码库的多角度探索，普通搜索直接处理。

## 记忆

用户长期偏好在 AGENTS.md；项目结论使用当前项目的 .pi/MEMORY.md。
使用 Magic Context 的 ctx_memory 和 ctx_note 管理项目记忆。只保存有复用价值的已确认结论。
临时任务进度保留在会话里。Magic Context 默认启用；单次运行可用 PI_MAGIC_CONTEXT_OFF=1 关闭。

## 权限

默认 `/permission smart`：由一个审核模型（judge，`deepseek/deepseek-v4-flash`）逐次判断每个有副作用工具调用的风险，对应 Codex 的 approve-for-me——不靠静态白名单。判 allow 直接执行；判 ask 落回人工确认；判 deny 阻断。只读工具（read/grep/find/ls）、`ctx_*` 记忆工具、`subagent`/`sweep` 不花审核费用。失败关闭：超时、报错、输出解析失败一律退回人工；无 UI（`pi -p`）时默认不让审核模型代为放行（`judge.headless: false`）。单次判断约 0.7–0.9 秒，同参数的重复调用在会话内缓存。

`/permission auto` 是按策略放行（常规操作直接过，高影响才问）；`manual` 每次询问；`locked` 拒绝需询问的操作；`full` 本会话不拦截。该扩展是工具调用前的策略确认，不是操作系统沙箱。

home 目录本身是 git 仓库（只为了让 magic-context 拿到稳定的项目身份），因此不能靠「在仓库内」放行 home 下的写入。`write`/`edit` 的自动放行目录写在 `extensions/pi-approval/config.json` 的 `allowedWriteRoots`：`~/.pi/agent`、`~/.agents`、`~/projects`、`~/ppt-master`、`~/tmp`（smart 模式下审核模型也会拿到这份清单）。审批扩展自身的 `.ts/.js/package.json` 即使位于 `~/.pi/agent` 也必须确认，防止改白名单绕过。
高影响或需求不明确的方案选择使用 `ask_user`；不要为普通、已明确的操作重复确认。

## 快捷命令

/use-fast：DeepSeek Flash / low；/use-balanced：auto/deepseek-v4.1-flash (分组容错) / medium。
/use-deep：DeepSeek Pro / high；/use-gpt：GPT Sol / high。
/agent-status 查看实际模型和工具；/undo list 与 /undo last 查看或恢复 edit/write 前快照。
