# Pi Agent Configuration Changelog

## 2026-10-23 - Major Cleanup and Fixes

### P1 修复（功能失败）

1. **修复 /use-balanced 命令**
   - 从 `huanling-deepseek/deepseek-v4.1-flash` 改为 `magpie/huanling-deepseek/deepseek-v4.1-flash`
   - 更新 AGENTS.md 描述为 "DeepSeek V4.1 Flash / medium"

2. **移除 XDG_CONFIG_HOME 全局劫持**
   - `magic-context-loader.ts` 不再修改全局 XDG_CONFIG_HOME
   - 归档 8.4MB Chrome、fcitx、Kingsoft 等污染文件到 `archive/xdg-pollution/`

3. **修正权限配置语义**
   - 设置 `allowProjectWrites: true` 与 AGENTS.md 文档一致
   - 项目内写入现在走 review（auto 模式自动放行）而非 ask

### P2 修复（冗余与优化）

4. **移除 resident-memory 死代码**
   - 删除 `extensions/resident-memory.ts`（读取不存在的 RESIDENT.md）
   - 从 `settings.json` 移除引用

5. **清理 settings.json 历史残留**
   - 移除对已删除文件的排除配置（smart-router.ts, cleanup-guard.ts）

6. **配置审计日志自动轮转**
   - 创建 systemd timer `pi-audit-rotate.timer`（每周运行）
   - 当 decisions.jsonl 超过 1MB 时压缩归档，保留最近 100 行
   - 保留 pi-safety shots 最近 10 个会话

7. **清理未使用的 ONNX 依赖**
   - 归档 `onnxruntime-node`（548MB）和 `onnxruntime-web`（130MB）
   - vendor 从 772MB 缩减至 88MB（节省 684MB）

8. **修复模型元数据**
   - 补全 3 个 gpt-6 模型的 contextWindow 和 maxTokens
   - 提升 deepseek 推理模型 maxTokens 从 8192 至 32768
   - 修正 `auto/deepseek-v4.1-flash` 的 thinkingLevelMap（medium 映射到 medium）

9. **重命名 provider 为语义化名称**
   - `my-provider` → `apibasis`
   - `my-provider-2` → `deepseek`
   - `my-provider-3` → `acctoken`
   - 更新所有子代理 frontmatter 引用

10. **初始化 Git 仓库**
    - 建立版本控制，包含完整 .gitignore
    - 排除敏感文件（auth.json）、会话、审计日志等

11. **文档 provider 回退策略**
    - 创建 `fallback-note.md` 说明手动回退方法
    - Pi 框架目前不支持自动回退

### 文件结构变化

**新增：**
- `.git/` - Git 仓库
- `.gitignore` - 忽略配置
- `fallback-note.md` - Provider 回退说明
- `CHANGELOG.md` - 本文件
- `~/.config/systemd/user/pi-audit-rotate.{timer,service}` - 审计轮转服务

**归档：**
- `archive/xdg-pollution/` - XDG 污染文件（9MB）
- `archive/unused-dependencies/` - ONNX 依赖（675MB）
- `archive/disabled-extensions/resident-memory.ts`
- `archive/pre-fix-backup-*.tar.gz` - 修复前完整备份

**修改：**
- `extensions/magic-context-loader.ts` - 移除 XDG 劫持
- `extensions/model-switch.ts` - 修正 provider 名称
- `extensions/pi-approval/config.json` - allowProjectWrites: true
- `settings.json` - 移除 resident-memory 和废弃排除项
- `models.json` - provider 重命名 + 元数据补全
- `agents/*.md` - 更新模型引用
- `AGENTS.md` - 更新快捷命令描述

### 验证结果

- ✅ 所有 11 项问题已修复
- ✅ 空间节省：693MB（684MB ONNX + 9MB XDG）
- ✅ Git 历史已建立，2 commits
- ✅ Systemd timer 已启用并测试

### 下次启动验证项

1. 测试 `/use-balanced` 是否正常切换
2. 确认 Magic Context historian 无警告
3. 验证项目内写入不再弹确认
4. 检查 `magic-context-config/` 无新增污染文件
