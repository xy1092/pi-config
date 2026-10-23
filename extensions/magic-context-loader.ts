import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default async function(pi: ExtensionAPI) {
  const dir = getAgentDir();
  const storageDir = join(dir, "magic-context-storage");
  
  // 设置 Magic Context 的存储目录（不污染全局 XDG）
  process.env.MAGIC_CONTEXT_STORAGE_DIR = storageDir;
  
  // 动态加载 Magic Context 插件
  const module = await import(pathToFileURL(join(dir, "vendor/node_modules/@cortexkit/pi-magic-context/dist/index.js")).href);
  await module.default(pi);
}
