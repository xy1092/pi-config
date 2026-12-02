import { createCodemodeExtension, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

const onDemandTools = new Set([
  "source_check",
  "knowledge_plan",
  "knowledge_configure",
  "knowledge_add",
  "knowledge_update",
  "knowledge_status",
  "knowledge_doctor",
  "knowledge_show",
  "knowledge_remove",
  "knowledge_export",
  "knowledge_import",
  "knowledge_clear",
]);

export default function (pi: ExtensionAPI) {
  // External model requests must go through registered tools and their approval rules.
  createCodemodeExtension({ models: false })({
    ...pi,
    registerTool(tool) {
      const prepareLoadout = tool.prepareLoadout;
      pi.registerTool({
        ...tool,
        prepareLoadout(loadout) {
          const changes = prepareLoadout?.(loadout);
          const hidden = loadout.callable.filter(({ name }) => onDemandTools.has(name));
          const only = pi.getSettings().codemode?.mode === "only";
          if (!only && !hidden.length) return changes;

          return {
            descriptions: {
              ...changes?.descriptions,
              codemode:
                `${changes?.descriptions?.codemode ?? tool.description}\n\n` +
                (only
                  ? "Use Codemode for routine tool calls, including single calls. Start with tools.read, tools.grep, tools.find, tools.ls, tools.edit, tools.write, or tools.exec_command as appropriate. Read a matching skill with tools.read before using it. "
                  : "Source verification (source_check) and knowledge-base administration are available on demand. ") +
                "Use searchTools() and describeTool() to find unfamiliar tools and their exact arguments. Call model-only tools such as ask_user_question and subagent directly.",
            },
            hiddenDeclarations: [...new Set([
              ...(changes?.hiddenDeclarations ?? []),
              ...hidden.map(({ name }) => name),
            ])],
          };
        },
      });
    },
  });
}
