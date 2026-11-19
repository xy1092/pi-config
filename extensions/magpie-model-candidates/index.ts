/**
 * routing.ts — dynamic per-launch model choice for pi-work (pilot extension).
 *
 * Registers one tool, `model_candidates`, that answers: "which trusted magpie model should I
 * pass to the next subagent launch, for this kind of task?" It reads the **live** Pi model
 * registry (`ctx.modelRegistry`), never a file, and answers from the fixed `magpie` provider
 * only. The same answer is available to a human as `/model-candidates <tier>`; that command is
 * read-only and takes only the tier, so the pilot can be inspected without a model call.
 *
 * What it deliberately cannot do — the caller (a model, a codemode script, or a human) has no
 * argument that reaches any of these:
 *   - choose a provider, model, apiKey, baseUrl or credential,
 *   - add a candidate id: ids come only from the policy table in routing-core.ts,
 *   - change the active tools, thinking level, permissions or approval policy,
 *   - call another tool (`ctx.executeTool` is never used), launch a run, or write a file,
 *   - widen the answer: `exclude` only removes candidates.
 *
 * The pilot's point is *narrower* than a virtual model: the router never routes anything by
 * itself. The main model asks for candidates, then passes one exact id to a single launch, so
 * the `pi-subagents` precedence chain (per-run override → provider-scoped role override →
 * `agentOverrides` → frontmatter `model` → `subagents.defaultModel` → parent model) is intact
 * and any manual pin still wins.
 *
 * Load it explicitly, for example:
 *   pi -ne -e <this file> --tools read,grep,find,ls,model_candidates
 *
 * Exposure defaults to `direct`, which is both model-callable and callable from codemode
 * scripts (`tools.model_candidates(...)` returns `structuredContent`). Set
 * `PI_ROUTING_EXPOSURE=codemode` to keep it out of the tool declarations and reach it only
 * from codemode scripts / `tool_search`. No other value is accepted.
 */

import { Type } from "typebox";
import type { JsonValue } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  MAX_CANDIDATES,
  PROVIDER,
  TIERS,
  isTier,
  parseRouterArguments,
  renderCandidateText,
  selectCandidates,
  type CatalogModel,
} from "./routing-core.ts";

const TOOL_NAME = "model_candidates";

const EXPOSURES = ["direct", "codemode"] as const;
type RoutingExposure = (typeof EXPOSURES)[number];

function resolveExposure(): RoutingExposure {
  const raw = (process.env.PI_ROUTING_EXPOSURE ?? "").trim();
  if (!raw) return "direct";
  const match = EXPOSURES.find((exposure) => exposure === raw);
  if (match) return match;
  throw new Error(
    `PI_ROUTING_EXPOSURE must be one of ${EXPOSURES.join(", ")} (got '${raw}'); ` +
      "the router does not load with an unknown exposure.",
  );
}

const CandidateSchema = Type.Object(
  {
    id: Type.String({ description: "Exact bare magpie model id" }),
    modelRef: Type.String({ description: "Exact provider/id to pass to one launch" }),
    provider: Type.String(),
    name: Type.String(),
    kind: Type.Literal("alias"),
    aliasPrefix: Type.Union([Type.Literal("auto"), Type.Literal("group")]),
    available: Type.Union([Type.Boolean(), Type.Null()]),
    inSessionScope: Type.Boolean(),
    contextWindow: Type.Union([Type.Number(), Type.Null()]),
    maxTokens: Type.Union([Type.Number(), Type.Null()]),
    costPerMTok: Type.Union([Type.Object({ input: Type.Number(), output: Type.Number() }), Type.Null()]),
    reasoning: Type.Boolean(),
    thinkingLevels: Type.Array(Type.String()),
    thinkingMapDeclared: Type.Boolean(),
    why: Type.String(),
  },
  { additionalProperties: false },
);

const OutputSchema = Type.Object(
  {
    tier: Type.String(),
    provider: Type.String(),
    tierSummary: Type.String(),
    recommended: Type.Union([Type.String(), Type.Null()]),
    candidates: Type.Array(CandidateSchema),
    registry: Type.Object({
      magpieModels: Type.Number(),
      policyIds: Type.Number(),
      matched: Type.Number(),
      sessionScope: Type.Union([Type.Literal("configured"), Type.Literal("unscoped")]),
    }),
    notes: Type.Array(Type.String()),
  },
  { additionalProperties: false },
);

const Parameters = Type.Object(
  {
    tier: Type.Union(
      TIERS.map((tier) => Type.Literal(tier)),
      {
        description:
          "fast = recon, lookups, mechanical edits; standard = well-scoped multi-file edits and focused reviews; " +
          "deep = hard but bounded reasoning; intent = scoping, planning, judgment",
      },
    ),
    exclude: Type.Optional(
      Type.Array(Type.String({ maxLength: 120 }), {
        maxItems: 8,
        description: "Ids already tried on this task; they are removed from the answer, nothing is added",
      }),
    ),
  },
  { additionalProperties: false },
);

/** Reads the live registry, for `magpie` only, and maps it to the pure core's view. */
function liveCatalog(ctx: ExtensionContext): CatalogModel[] {
  return ctx.modelRegistry
    .getAll()
    .filter((model) => model.provider === PROVIDER)
    .map(
      (model) =>
        ({
          id: model.id,
          provider: model.provider,
          name: model.name,
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          reasoning: model.reasoning,
          cost: model.cost,
          thinkingLevelMap: model.thinkingLevelMap,
          // A failed credential check must read as "unknown", not as "unavailable".
          available: hasConfiguredAuth(ctx, model),
        }) as CatalogModel,
    );
}

function hasConfiguredAuth(ctx: ExtensionContext, model: { id: string; provider: string }): boolean | undefined {
  try {
    const registered = ctx.modelRegistry.find(model.provider, model.id);
    if (!registered) return undefined;
    return ctx.modelRegistry.hasConfiguredAuth(registered);
  } catch {
    return undefined;
  }
}

function scopedIds(ctx: ExtensionContext): string[] {
  return (ctx.scopedModels ?? []).map((scoped) => `${scoped.model.provider}/${scoped.model.id}`);
}

export default function routingExtension(pi: ExtensionAPI): void {
  pi.on("before_agent_start", ({ systemPromptOptions }) => {
    const codeModeActive = pi.getActiveTools().includes("codemode");
    if (codeModeActive) {
      systemPromptOptions.sections.codemode_workflow = pi.getSettings().codemode?.mode === "only"
        ? "Use CodeMode for routine tool calls, even single calls. Use direct calls for model-only tools. " +
          "Return only the facts, counts, or artifact references needed for the task."
        : "Prefer CodeMode for related file reads, searches, or results that need filtering or aggregation. " +
          "Use a direct tool for a simple single call when there is little to combine or filter.";
    }
    systemPromptOptions.sections.magpie_subagent_models =
      "For authorized delegation, respect user-selected and project-pinned models. Otherwise, query " +
      (codeModeActive ? "model_candidates through CodeMode" : "model_candidates if available") +
      " for the task tier, then pass a returned modelRef in a direct subagent tool call. " +
      "Subagent dispatch and management are model-only and use direct tool calls.";
  });
  // Resolved at load time on purpose: an invalid value fails the load instead of surfacing
  // later as a half-registered extension.
  const exposure = resolveExposure();

  pi.registerTool({
    name: TOOL_NAME,
    label: "Model candidates",
    description:
      "Returns up to three exact magpie model ids for one task tier, read from the live Pi model registry. " +
      "Use it to choose the `model=` for a single subagent launch, then pass that id explicitly in the launch. " +
      "Tiers: fast (recon, lookups, mechanical edits), standard (well-scoped multi-file work, focused reviews), " +
      "deep (hard but bounded reasoning), intent (scoping, planning, judgment). " +
      "Candidates come from trusted Magpie auto/group routes matched to the task tier. Versions are compared only " +
      "for recognized auto aliases within the same family and tier. Read-only: it does not launch runs, change settings, call other tools, or grant permissions, and it " +
      "cannot answer with another provider or with an id the caller supplies. Ask again with `exclude` after a model " +
      "fails; do not guess an id from these results.",
    promptSnippet: "model_candidates(tier) — up to 3 trusted magpie model ids for a task tier",
    promptGuidelines: [
      "Ask model_candidates once per role decision, then pass the returned id explicitly to that one launch; keep the role pin when you are not overriding it.",
      "Never build a model id yourself or assume the newest name wins: only the ids this tool returns are trusted.",
    ],
    parameters: Parameters,
    outputSchema: OutputSchema,
    exposure,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    executionMode: "parallel",
    execute: async (_toolCallId, rawParams, _signal, _onUpdate, ctx) => {
      // Parse first: a rejected argument never reaches the registry.
      const args = parseRouterArguments(rawParams);
      const result = selectCandidates({
        tier: args.tier,
        exclude: args.exclude,
        catalog: liveCatalog(ctx).filter((model) => model.available === true),
        scopedIds: scopedIds(ctx),
      });
      const text = renderCandidateText(result);
      const empty = result.candidates.length === 0;
      return {
        content: [{ type: "text", text }],
        details: {
          tier: result.tier,
          recommended: result.recommended,
          ids: result.candidates.map((candidate) => candidate.modelRef),
          notes: result.notes,
        },
        structuredContent: result as unknown as JsonValue,
        // Empty is a legitimate answer, but the model must not treat it as "pick anything".
        isError: empty,
      };
    },
  });

  // Same answer as the tool, for a human at the prompt. Read-only, no arguments that matter
  // beyond the tier, and no way to launch anything: it exists so the pilot can be inspected
  // (and verified) without spending a model call.
  pi.registerCommand("model-candidates", {
    description: `Show what model_candidates answers for one tier (${TIERS.join("|")}); read-only`,
    handler: async (args, ctx) => {
      const tier = args.trim().split(/\s+/)[0] || "standard";
      if (!isTier(tier)) {
        ctx.ui.notify(`model-candidates: tier must be one of ${TIERS.join(", ")}`, "warning");
        return;
      }
      const result = selectCandidates({ tier, catalog: liveCatalog(ctx).filter((model) => model.available === true), scopedIds: scopedIds(ctx) });
      ctx.ui.notify(renderCandidateText(result), result.candidates.length > 0 ? "info" : "warning");
    },
  });
}

// Re-exported for the lane's own tests and for reviewers diffing the bound against the policy.
export { MAX_CANDIDATES };
