import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default async function (pi: ExtensionAPI) {
  if (process.env.PI_MAGIC_CONTEXT_OFF === "1") return;

  const dir = getAgentDir();
  const storageDir = join(dir, "magic-context-storage");
  mkdirSync(storageDir, { recursive: true, mode: 0o700 });
  process.env.MAGIC_CONTEXT_STORAGE_DIR = storageDir;
  process.env.MAGIC_CONTEXT_LOG_PATH = join(storageDir, "magic-context.log");

  // Keep the existing database; let Magic Context load and validate its own config.
  const module = await import(pathToFileURL(join(dir, "vendor/node_modules/@cortexkit/pi-magic-context/dist/index.js")).href);
  await module.default(pi);
}
