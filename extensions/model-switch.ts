import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
const presets = {
  fast: ["deepseek", "deepseek-v4-flash", "low"],
  balanced: ["magpie", "huanling-deepseek/deepseek-v4.1-flash", "medium"],
  deep: ["deepseek", "deepseek-v4-pro", "high"],
  gpt: ["apibasis", "gpt-5.6-sol", "high"],
} as const;
export default function(pi: ExtensionAPI) {
  for (const [name, [provider, id, thinking]] of Object.entries(presets)) {
    pi.registerCommand("use-" + name, {
      description: "切换到 " + provider + "/" + id + " (" + thinking + ")",
      handler: async (_args, ctx) => {
        const model = ctx.modelRegistry.find(provider, id);
        if (!model) { ctx.ui.notify("模型未注册：" + provider + "/" + id, "error"); return; }
        if (!await pi.setModel(model)) { ctx.ui.notify("模型凭据不可用", "error"); return; }
        pi.setThinkingLevel(thinking);
        ctx.ui.notify("已切换：" + provider + "/" + id + " · " + thinking, "info");
      }
    });
  }
  pi.registerCommand("agent-status", {
    description: "查看当前模型、思考强度和可用工具",
    handler: async (_args, ctx) => ctx.ui.notify(JSON.stringify({model: ctx.model ? ctx.model.provider + "/" + ctx.model.id : null, thinking: pi.getThinkingLevel(), tools: pi.getActiveTools()}, null, 2), "info")
  });
}

