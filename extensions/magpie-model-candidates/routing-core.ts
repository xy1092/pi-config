/**
 * routing-core.ts — pi-work per-launch model routing policy.
 *
 * Pure module: no Pi imports, no I/O, no environment reads. Everything the extension needs
 * from the live Pi model registry is passed in as data, so this file is testable with plain
 * `node --test` (Node 24 type stripping) and reviewable on its own.
 *
 * Invariants this file enforces (they are the point of the pilot):
 *
 *  1. Provider is fixed: only `magpie`. There is no argument, env var or field that widens it.
 *  2. Candidate families come from `TIER_POLICY`. A recognized versioned auto alias may
 *     upgrade within the same exact family/tier shape using the live catalog.
 *  3. At most `MAX_CANDIDATES` (3) exact ids come back. There is no code path that returns
 *     the whole catalog.
 *  4. The caller can only *narrow* the answer (`exclude`) and only *ask* for a tier. It
 *     cannot add candidate ids, pick a provider, set credentials, or reach other tools:
 *     `parseRouterArguments` rejects any other field by name.
 *  5. Unversioned and custom group aliases are matched exactly; their names do not
 *     establish which upstream model they use.
 */

/** The only provider the router may answer from. */
export const PROVIDER = "magpie";

/** Task tiers, aligned with the four tiers in pi-subagents `docs/models.md`. */
export const TIERS = ["fast", "standard", "deep", "intent"] as const;
export type Tier = (typeof TIERS)[number];

/** Hard upper bound on returned candidates. "Up to 3", never more. */
export const MAX_CANDIDATES = 3;

/** Hard upper bound on `exclude` entries, so a call cannot grow without limit. */
export const MAX_EXCLUDE = 8;

/** Upper bound on one id string the caller may pass in `exclude`. */
export const MAX_ID_CHARS = 120;

/** Thinking levels Pi knows about, in the order used by the model catalog. */
export const MODEL_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/**
 * Trusted alias prefixes. A magpie routing group resolves server-side, so an alias stays
 * valid when the gateway re-points it; that is why the policy may only name these.
 */
const TRUSTED_ALIAS = /^(?:auto|group)\//;

/**
 * Field names that would mean "let the caller choose the model / provider / permissions".
 * They are listed only so the rejection can say *why* instead of "unknown field".
 */
const FORBIDDEN_ARGUMENTS = [
  "model",
  "models",
  "modelRef",
  "provider",
  "apiKey",
  "api_key",
  "baseUrl",
  "tools",
  "tool",
  "permissions",
  "permission",
  "grants",
  "launch",
  "run",
  "subagent",
  "role",
  "thinking",
] as const;

export interface PolicyEntry {
  /** Exact magpie model id (a trusted alias). */
  readonly id: string;
  /** Why this id is in this tier — the justification a reviewer can check. */
  readonly why: string;
}

export interface TierPolicy {
  /** One-line description of the tier, reused in the tool description. */
  readonly summary: string;
  /** Ordered preference. Order is a human decision, not a runtime ranking. */
  readonly candidates: readonly PolicyEntry[];
}

/**
 * tier → ordered trusted aliases.
 *
 * Ordering rationale (all within pi-work's `enabledModels` scope, `magpie/auto/*` and
 * `magpie/group/*`, so every answer is also inside the model picker the session shows):
 *
 *  - fast: cheapest aliases that still carry ~1M context, for recon and mechanical edits.
 *  - standard: pi-work's own default first (keeps the parent prompt cache warm), then two
 *    same-price-band alternatives from different vendors.
 *  - deep: top reasoning aliases, cheapest first, plus one different-family fallback.
 *  - intent: the alias family pi-work already pins for planning, then the "taste" family.
 *    Only two entries: a third would not be defensible, and "up to 3" allows fewer.
 */
export const TIER_POLICY: Readonly<Record<Tier, TierPolicy>> = {
  fast: {
    summary: "cheap workhorse: recon, lookups, mechanical single-file edits",
    candidates: [
      { id: "auto/deepseek-v4.1-flash", why: "pi-work default alias; cheapest 1M-context tier" },
      { id: "auto/glm-5.3-flash", why: "same price band as the default, different vendor" },
      { id: "auto/minimax-m3.1-flash", why: "same price band, third vendor for quota spread" },
    ],
  },
  standard: {
    summary: "well-scoped work: routine multi-file edits, focused reviews",
    candidates: [
      { id: "auto/deepseek-v4.1-flash", why: "current pi-work default; keeps parent cache warm" },
      { id: "auto/kimi-k3.1-pro", why: "mid-price alias with 1M context" },
      { id: "group/gemini", why: "mid-price alias, different family for a second opinion" },
    ],
  },
  deep: {
    summary: "hard but bounded work: subtle design, hard debugging",
    candidates: [
      { id: "auto/gpt-6.1-sol", why: "top reasoning alias, cheaper of the sol/astra pair" },
      { id: "auto/gpt-6-astra", why: "heavier reasoning alias; pw-auditor already pins it" },
      { id: "auto/claude-opus-5-5", why: "different family fallback when the GPT aliases are down" },
    ],
  },
  intent: {
    summary: "scoping and judgment: planning, ambiguity, taste",
    candidates: [
      { id: "auto/claude-opus-5-5", why: "alias family pw-planner already pins for planning" },
      { id: "group/claude-fable-5.2", why: "alias in the claude family used for taste decisions" },
    ],
  },
};

/**
 * Structural subset of a Pi registry chat model. The extension fills it from
 * `ctx.modelRegistry`; tests fill it from a fixture.
 */
export interface CatalogModel {
  readonly id: string;
  readonly provider: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly reasoning?: boolean;
  readonly cost?: {
    readonly input?: number;
    readonly output?: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  };
  readonly thinkingLevelMap?: Readonly<Record<string, string | null | undefined>>;
  /** `hasConfiguredAuth()` for this model; `undefined` when the check failed. */
  readonly available?: boolean;
}

export interface ModelCandidate {
  /** Exact bare magpie id, e.g. `auto/deepseek-v4.1-flash`. */
  readonly id: string;
  /** Exact `provider/id` to hand to a per-run override, e.g. `magpie/auto/deepseek-v4.1-flash`. */
  readonly modelRef: string;
  readonly provider: typeof PROVIDER;
  readonly name: string;
  /** Always `alias`: policy ids are trusted routing aliases. */
  readonly kind: "alias";
  readonly aliasPrefix: "auto" | "group";
  /** `null` when the credential check could not be made. */
  readonly available: boolean | null;
  /** True when the id is inside the session's resolved model scope (or the scope is empty). */
  readonly inSessionScope: boolean;
  readonly contextWindow: number | null;
  readonly maxTokens: number | null;
  readonly costPerMTok: { readonly input: number; readonly output: number } | null;
  readonly reasoning: boolean;
  /** Thinking levels this entry explicitly maps to a non-null value. */
  readonly thinkingLevels: readonly string[];
  /** False when the entry declares no map, so provider defaults apply. */
  readonly thinkingMapDeclared: boolean;
  /** Tier justification for this entry. */
  readonly why: string;
}

export interface CandidateResult {
  readonly tier: Tier;
  readonly provider: typeof PROVIDER;
  readonly tierSummary: string;
  /** `candidates[0].modelRef`, or `null` when nothing trusted is available. */
  readonly recommended: string | null;
  readonly candidates: readonly ModelCandidate[];
  readonly registry: {
    /** Chat models of the fixed provider currently in the live registry. */
    readonly magpieModels: number;
    /** How many ids the tier policy names. */
    readonly policyIds: number;
    /** How many of those were found and returned. */
    readonly matched: number;
    /** `unscoped` means every available model is usable, so scope never hides a candidate. */
    readonly sessionScope: "configured" | "unscoped";
  };
  /** Degradations worth surfacing: ids missing from the registry, skipped entries. */
  readonly notes: readonly string[];
}

export function isTier(value: unknown): value is Tier {
  return typeof value === "string" && (TIERS as readonly string[]).includes(value);
}

/**
 * Machine-checked policy invariants. Called at module load, so a bad edit to
 * `TIER_POLICY` fails the extension load instead of silently widening the router.
 */
export function assertPolicyTable(): void {
  for (const tier of TIERS) {
    const policy = TIER_POLICY[tier];
    if (!policy) throw new Error(`routing policy is missing tier '${tier}'`);
    if (policy.candidates.length > MAX_CANDIDATES) {
      throw new Error(`tier '${tier}' has ${policy.candidates.length} candidates; the maximum is ${MAX_CANDIDATES}`);
    }
    const seen = new Set<string>();
    for (const entry of policy.candidates) {
      if (!TRUSTED_ALIAS.test(entry.id)) {
        throw new Error(`tier '${tier}' names '${entry.id}', which is not a trusted auto/ or group/ alias`);
      }
      if (seen.has(entry.id)) throw new Error(`tier '${tier}' names '${entry.id}' twice`);
      seen.add(entry.id);
      if (!entry.why.trim()) throw new Error(`tier '${tier}' entry '${entry.id}' has no justification`);
    }
  }
}

assertPolicyTable();

/** `provider/id` or bare id → bare id, for comparisons. */
function bareId(value: string): string {
  const trimmed = value.trim();
  const prefix = `${PROVIDER}/`;
  return (trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed).toLowerCase();
}

function positiveNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function candidateCost(model: CatalogModel): ModelCandidate["costPerMTok"] {
  const input = model.cost?.input;
  const output = model.cost?.output;
  if (typeof input !== "number" && typeof output !== "number") return null;
  return { input: typeof input === "number" ? input : 0, output: typeof output === "number" ? output : 0 };
}

function candidateThinkingLevels(model: CatalogModel): string[] {
  const map = model.thinkingLevelMap;
  if (!map) return [];
  const levels: string[] = [];
  for (const level of MODEL_THINKING_LEVELS) {
    if (map[level] !== null && map[level] !== undefined) levels.push(level);
  }
  return levels;
}

function toCandidate(model: CatalogModel, entry: PolicyEntry, scoped: ReadonlySet<string>): ModelCandidate {
  const modelRef = `${PROVIDER}/${model.id}`;
  return {
    id: model.id,
    modelRef,
    provider: PROVIDER,
    name: model.name?.trim() || model.id,
    kind: "alias",
    aliasPrefix: model.id.startsWith("group/") ? "group" : "auto",
    available: typeof model.available === "boolean" ? model.available : null,
    inSessionScope: scoped.size === 0 ? true : scoped.has(model.id.toLowerCase()),
    contextWindow: positiveNumber(model.contextWindow),
    maxTokens: positiveNumber(model.maxTokens),
    costPerMTok: candidateCost(model),
    reasoning: model.reasoning === true,
    thinkingLevels: candidateThinkingLevels(model),
    thinkingMapDeclared: model.thinkingLevelMap !== undefined,
    why: entry.why,
  };
}

export interface SelectInput {
  readonly tier: Tier;
  /** Ids (bare or `provider/id`) the caller has already tried; only narrows the answer. */
  readonly exclude?: readonly string[];
  /** Live registry view. Only entries of `PROVIDER` are considered. */
  readonly catalog: readonly CatalogModel[];
  /** Resolved session model scope as `provider/id`. Empty or absent means unscoped. */
  readonly scopedIds?: readonly string[];
}

function versionedAlias(id: string): { family: string; version: number[] } | undefined {
  const match = /^(auto\/(?:deepseek-v|glm-|minimax-m|kimi-k|gpt-|claude-opus-))(\d+(?:[.-]\d+)*)(-[a-z]+)?$/.exec(id);
  if (!match) return undefined;
  return { family: `${match[1]}${match[3] ?? ""}`, version: match[2].split(/[.-]/).map(Number) };
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

export function selectCandidates(input: SelectInput): CandidateResult {
  const { tier } = input;
  const policy = TIER_POLICY[tier];
  if (!policy) throw new Error(`unknown tier '${String(tier)}'`);

  const magpieModels = input.catalog.filter((model) => model.provider === PROVIDER);
  const byId = new Map<string, CatalogModel>();
  for (const model of magpieModels) byId.set(model.id.toLowerCase(), model);

  const scoped = new Set((input.scopedIds ?? []).map(bareId));
  const excluded = new Set((input.exclude ?? []).map(bareId));

  const notes: string[] = [];
  const candidates: ModelCandidate[] = [];
  let skipped = 0;

  for (const entry of policy.candidates) {
    if (candidates.length >= MAX_CANDIDATES) break;
    const policyId = entry.id.toLowerCase();
    const baseline = versionedAlias(policyId);
    let model = excluded.has(policyId) ? undefined : byId.get(policyId);
    let chosenVersion = baseline?.version;
    if (baseline) {
      for (const [id, candidate] of byId) {
        if (excluded.has(id)) continue;
        const alias = versionedAlias(id);
        if (alias?.family !== baseline.family || compareVersions(alias.version, baseline.version) < 0) continue;
        if (!model || compareVersions(alias.version, chosenVersion ?? baseline.version) > 0) {
          model = candidate;
          chosenVersion = alias.version;
        }
      }
    }
    if (!model && excluded.has(policyId)) {
      skipped += 1;
      continue;
    }
    if (!model) {
      notes.push(`${PROVIDER}/${entry.id} is not in the live registry; skipped, not substituted`);
      continue;
    }
    candidates.push(toCandidate(model, model.id.toLowerCase() === policyId ? entry : {
      id: model.id,
      why: `Newer visible auto alias for the same family and task tier as ${entry.id}`,
    }, scoped));
  }

  if (skipped > 0) notes.push(`${skipped} policy id(s) skipped because the caller excluded them`);

  return {
    tier,
    provider: PROVIDER,
    tierSummary: policy.summary,
    recommended: candidates[0]?.modelRef ?? null,
    candidates,
    registry: {
      magpieModels: magpieModels.length,
      policyIds: policy.candidates.length,
      matched: candidates.length,
      sessionScope: scoped.size === 0 ? "unscoped" : "configured",
    },
    notes,
  };
}

export interface RouterArguments {
  readonly tier: Tier;
  readonly exclude: readonly string[];
}

function parseExclude(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("`exclude` must be an array of model ids.");
  if (value.length > MAX_EXCLUDE) throw new Error(`\`exclude\` accepts at most ${MAX_EXCLUDE} ids.`);
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") throw new Error("`exclude` entries must be strings.");
    const id = entry.trim();
    if (!id) continue;
    if (id.length > MAX_ID_CHARS) {
      throw new Error(`\`exclude\` entries are limited to ${MAX_ID_CHARS} characters.`);
    }
    out.push(id);
  }
  return out;
}

/**
 * Validates the raw tool arguments. This is the only place the caller's input is read, and
 * it accepts exactly `tier` and `exclude`: anything that could mean "choose my own model,
 * provider, credential, tool set or permissions" is rejected by name.
 */
export function parseRouterArguments(raw: unknown): RouterArguments {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("model_candidates takes one object with `tier`; it accepts no other shape.");
  }
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (key === "tier" || key === "exclude") continue;
    if ((FORBIDDEN_ARGUMENTS as readonly string[]).includes(key)) {
      throw new Error(
        `model_candidates cannot take \`${key}\`: the router is read-only and returns model ids only. ` +
          "It never selects a model for you, sets a provider or credentials, changes tools or permissions, or launches a run.",
      );
    }
    throw new Error(`unsupported argument \`${key}\`: model_candidates accepts only \`tier\` and \`exclude\`.`);
  }
  if (!isTier(input.tier)) {
    throw new Error(`\`tier\` must be one of ${TIERS.join(", ")}.`);
  }
  return { tier: input.tier, exclude: parseExclude(input.exclude) };
}

function formatContext(value: number | null): string {
  if (value === null) return "ctx ?";
  if (value >= 1_000_000) return `ctx ${(value / 1_000_000).toFixed(2)}M`;
  return `ctx ${Math.round(value / 1000)}k`;
}

function formatPrice(cost: ModelCandidate["costPerMTok"]): string {
  if (!cost) return "price unknown";
  return `$${cost.input}/$${cost.output} per Mtok`;
}

/** Model-facing text: bounded, one line per candidate, no catalog dump. */
export function renderCandidateText(result: CandidateResult): string {
  const lines: string[] = [];
  if (result.candidates.length === 0) {
    lines.push(`no trusted magpie candidate for tier '${result.tier}'. Do not guess a model id.`);
  } else {
    lines.push(`tier=${result.tier} recommended=${result.recommended}`);
    result.candidates.forEach((candidate, index) => {
      const levels = candidate.thinkingMapDeclared
        ? candidate.thinkingLevels.length > 0
          ? `thinking ${candidate.thinkingLevels.join(",")}`
          : "thinking none"
        : "thinking provider-default";
      const availability = candidate.available === null ? "auth unknown" : candidate.available ? "auth ok" : "no auth";
      lines.push(
        `${index + 1}. ${candidate.modelRef} — ${candidate.name}; ${formatContext(candidate.contextWindow)}; ` +
          `${formatPrice(candidate.costPerMTok)}; ${levels}; ${availability}; ${candidate.why}`,
      );
    });
    lines.push("Pass one of these ids explicitly to a single launch, or pass nothing to keep the role pin.");
  }
  for (const note of result.notes) lines.push(`note: ${note}`);
  return lines.join("\n");
}
