# Provider 回退配置说明

当前配置的 defaultProvider: "magpie" 是本地代理，提供最佳体验。

## 手动回退方案

如果 magpie 不可用，可通过以下方式切换：

1. **临时切换（本会话）**
   ```
   /model deepseek/deepseek-v4-pro
   /model apibasis/gpt-5.6-sol
   ```

2. **持久切换（修改配置）**
   编辑 `~/.pi/agent/settings.json`:
   ```json
   "defaultProvider": "deepseek",
   "defaultModel": "deepseek-v4-pro"
   ```

## 可用的 provider

- **magpie** (本地代理) - 最优先，支持多个上游
- **deepseek** (api.deepseek.com) - DeepSeek 官方
- **apibasis** (apibasis.com) - GPT 系列
- **acctoken** (acctoken.com) - 多模型聚合

## 未来改进

Pi 框架目前不支持自动 provider 回退，需要手动切换。
可考虑实现自定义扩展监听连接失败事件并自动尝试备用 provider。
