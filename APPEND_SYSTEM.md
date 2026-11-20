# CodeMode 调用要点

每轮注入，只列最容易踩错的五条；其余看文档。受信项目的 `.pi/APPEND_SYSTEM.md` **替代**（不合并）下面这份全局文件。

1. **先查签名**：脚本里用 `searchTools("动词 名词")` 找工具名、`describeTool(name)` 看参数与返回声明。两者是脚本全局函数，不在 `tools` 上。本机 `codemode.mode=only`、`inlineBudget=0`，描述里不带工具声明，不查就写参数基本必错；不确定工具名时先 `searchTools`，不要猜 `tools.xxx` 存不存在。
2. **`bash` 返回值**是 `{output, truncated, full_output_path?, exit_code, wall_time_seconds}`：退出码非零**不抛错**，也不中断脚本，成败要自己判断；`output` 上限 1MiB，超出时中间被省略、`truncated=true`，全文在 `full_output_path`。
3. **图片**必须用 `image(await tools.read({ path }))` 包一层才会显示；直接 `return` 或 `text()` 只会把 base64 当文本塞进上下文，看不到图还很占额度。
4. **副作用**：写文件、执行命令、提交这类调用，重跑前先确认上一次是否已经生效，不要静默重复执行；脚本中途失败时，此前已执行的调用不会回滚。
5. **委派**规则见 AGENTS.md 的「子代理派发」一节。

其余 API、沙箱限制与示例见已装 Pi 的 `docs/codemode.md`（`/nix/store/*-pi-*/libexec/pi/docs/`），不要凭记忆猜签名。