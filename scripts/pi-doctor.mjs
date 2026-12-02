#!/usr/bin/env node
// pi-doctor - read-only self-check for this Pi deployment.
//
//   node ~/.pi/agent/scripts/pi-doctor.mjs
//   node ~/.pi/agent/scripts/pi-doctor.mjs --json
//   node ~/.pi/agent/scripts/pi-doctor.mjs --agent-dir /tmp/fixture --modules core
//
// It answers one question: does this machine actually run the configuration that
// AGENTS.md and docs/pi-upgrade.md describe?
//
// Every check is read-only: nothing is installed, downloaded, started or written.
// The single network call is an embedding probe POSTed to the loopback unit from
// magic-context.jsonc (127.0.0.1 by default): it only asks for one vector, keeps the
// dimension, and never logs the vector or the prompt it was given.
// That is also why this script never calls `pi list` - on Pi 1.5.2 that command
// installs packages declared in settings.json but absent on disk, so it is a
// write operation disguised as a listing. Package state is read from
// npm/node_modules/<pkg>/package.json instead.
//
// Exit codes: 0 = no FAIL, 1 = at least one FAIL, 2 = bad usage.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyIdentity } from './pi-knowledge-identity.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_AGENT_DIR = path.resolve(SCRIPT_DIR, '..');

const MODULES = ['core', 'memory', 'magpie'];

// Files that must exist and be non-empty for the deployment to work at all.
const CORE_FILES = [
  'settings.json',
  'AGENTS.md',
  'APPEND_SYSTEM.md',
  'models.json',
  'web-search.json',
  'prompts/delegate.md',
  'extensions/pi-permission-system/config.json',
  'extensions/subagent/config.json',
  'extensions/magic-context-loader.ts',
  'extensions/resident-memory.ts',
];

// Files scanned for an unresolved {{PLACEHOLDER}}: a literal one in a live config
// is not a style problem, it is a Pi that will not start the way it is documented.
const PLACEHOLDER_FILES = [
  'settings.json',
  'AGENTS.md',
  'APPEND_SYSTEM.md',
  'models.json',
  'web-search.json',
  'extensions/subagent/config.json',
  'prompts/delegate.md',
];

// The deployment pins these Magic Context values on purpose. Drift here silently changes
// injection and compaction, so each one is compared in every config copy that exists.
//
// 2026-12-02 slimming (Phase 4): the injection budget dropped 16000 -> 3000, the dreamer was
// switched off, and the percentage/protected-token pair became an absolute token threshold
// (Magic Context clamps it to 90% of a small window). Pinning values that are no longer in the
// file would be a permanent FAIL, so the removed keys were removed from this list too.
const PINNED_MC = [
  ['memory.injection_budget_tokens', (c) => c.memory && c.memory.injection_budget_tokens, 3000],
  ['execute_threshold_tokens.default',
    (c) => c.execute_threshold_tokens && c.execute_threshold_tokens.default, 400000],
  ['dreamer.disable', (c) => c.dreamer && c.dreamer.disable, true],
  ['historian_timeout_ms', (c) => c.historian_timeout_ms, 600000],
  ['history_budget_percentage', (c) => c.history_budget_percentage, 0.25],
];

// Both prompt files are injected on every turn, so each one has a hard size budget. The
// numbers are the Phase 3 split (AGENTS.md is the short cross-role baseline, APPEND_SYSTEM.md
// carries the operational detail), and they are measured in BYTES: `wc -c` is the command the
// docs quote, and a multi-byte Chinese character costs three bytes on the wire.
const AGENTS_MD_BUDGET = 2500;
const APPEND_SYSTEM_BUDGET = 6000;

const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// The Magic Context roles whose model choice names a thinking level. A level the model maps to
// null is not requested at all - the provider default silently applies instead.
const MC_MODEL_ROLES = ['historian', 'dreamer'];

// Tool names this deployment can plausibly declare in an agent's `tools:` list.
// Unknown names are a WARN, not a FAIL: a new package may add tools at any time.
//
// `bash`/`ask_user` are gone as of the 2026-12-02 switch: the shell is `exec_command` (with
// `pty_session` / `write_stdin` from pi-codex-exec) and questions are `ask_user_question`
// (pi-native-questions). Keeping the retired names here would make a role that still lists
// them look valid while the child silently gets no shell.
const KNOWN_TOOLS = new Set([
  'read', 'write', 'edit', 'grep', 'find', 'ls', 'codemode', 'image', 'skill', 'todowrite',
  'exec_command', 'pty_session', 'write_stdin', 'ask_user_question',
  'subagent', 'subagents_enable', 'subagent_supervisor', 'contact_supervisor', 'bg_wait',
  'model_candidates',
  'web_search', 'fetch_content', 'get_search_content', 'source_check',
  'knowledge_search', 'knowledge_list', 'knowledge_manage', 'knowledge_index',
  'ctx_search', 'ctx_expand', 'ctx_memory', 'ctx_note', 'ctx_docs',
  'sweep', 'mission', 'agent_browser', 'find_roots', 'observe_ui', 'act_ui',
]);

const USAGE = [
  'Usage: node scripts/pi-doctor.mjs [options]',
  '',
  '  --home DIR        home directory to report (default: $HOME)',
  '  --agent-dir DIR   Pi agent directory (default: the repository this script lives in)',
  '  --modules LIST    comma list of: ' + MODULES.join(', ') + ' (default: all)',
  '                    core:   Pi binary, settings, packages, models, files, placeholders,',
  '                            roles, permission gate, sandbox tools, prompt budgets,',
  '                            extensions, role files, web-search, subagent config,',
  '                            credentials, codemode, rtk, bwrap, pdf service, mcp.json',
  '                    memory: Magic Context thresholds/vendor packages/embedding,',
  '                            model fallback thinking levels, resident memory canary,',
  '                            local embedding probe',
  '                    magpie: the magpie provider route in models.json',
  '  --json            print the result as JSON',
  '  --help            show this text',
  '',
  'Read-only. Never calls `pi list` (that command installs packages on Pi 1.5.2).',
].join('\n');

// ---------------------------------------------------------------- utilities

function parseArgs(argv) {
  const opts = { modules: MODULES.slice(), json: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(arg + ' needs a value');
      i += 1;
      return next;
    };
    if (arg === '--home') opts.home = value();
    else if (arg === '--agent-dir') opts.agentDir = value();
    else if (arg === '--modules') {
      opts.modules = value().split(',').map((s) => s.trim()).filter(Boolean);
      for (const name of opts.modules) {
        if (!MODULES.includes(name)) throw new Error('unknown module: ' + name);
      }
    } else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error('unknown argument: ' + arg);
  }
  return opts;
}

const read = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

const exists = (file) => fs.existsSync(file);

/** JSON with comments and trailing commas, without a dependency. */
function parseJsonc(text) {
  if (typeof text !== 'string') throw new Error('no content');
  const chars = [];
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      chars.push(ch);
      if (ch === '\\') {
        chars.push(next === undefined ? '' : next);
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      chars.push(ch);
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    chars.push(ch);
  }
  const raw = chars.join('');
  const out = [];
  let inStr = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inStr) {
      out.push(ch);
      if (ch === '\\') {
        out.push(raw[i + 1] === undefined ? '' : raw[i + 1]);
        i += 1;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out.push(ch);
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < raw.length && /\s/.test(raw[j])) j += 1;
      if (raw[j] === '}' || raw[j] === ']') continue;
    }
    out.push(ch);
  }
  return JSON.parse(out.join(''));
}

function tryParse(file) {
  const text = read(file);
  if (text === undefined) return { error: 'missing' };
  try {
    return { value: parseJsonc(text), text };
  } catch (error) {
    return { error: 'unparsable: ' + (error && error.message ? error.message : String(error)), text };
  }
}

/**
 * Strict JSON (plain JSON.parse) whose root must be an object.
 *
 * The configs Pi loads through `JSON.parse` - pi-web-access reads web-search.json, the
 * approval extension reads its config.json - do NOT tolerate the JSONC this repo uses for
 * magic-context.jsonc: a trailing comma is a hard load failure, not a style nit. A non-object
 * root ([] or a bare string) breaks the same way, so both are errors instead of being
 * normalised away by the JSONC parser.
 */
function tryParseStrict(file) {
  const text = read(file);
  if (text === undefined) return { error: 'missing' };
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { error: 'not strict JSON (JSON.parse rejects it: '
      + (error && error.message ? error.message : String(error)) + ')', text };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    const kind = Array.isArray(value) ? 'an array' : value === null ? 'null' : JSON.stringify(value);
    return { error: 'root value must be a JSON object, got ' + kind, text };
  }
  return { value, text };
}

/** First `---` fenced block of an agent markdown file. */
function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  return match ? match[1] : '';
}

/** Scalar or comma/block-list value of a frontmatter key. */
function fmField(body, key) {
  const inline = new RegExp('^' + key + ':\\s*(.*)$', 'm').exec(body);
  if (!inline) return undefined;
  const rest = inline[1].trim();
  if (rest.startsWith('[')) {
    return rest
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map((item) => item.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
  }
  if (rest !== '') {
    return rest
      .split(',')
      .map((item) => item.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
  }
  const lines = body.split('\n');
  const start = lines.findIndex((line) => line.startsWith(key + ':'));
  const values = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i])) break;
    const item = /^\s*-\s*(.+)$/.exec(lines[i]);
    if (item) values.push(item[1].trim().replace(/^["']|["']$/g, ''));
  }
  return values;
}

/**
 * Raw text after `key:` on its line, without list splitting.
 *
 * `[ \t]*` and not `\s*`: `\s` matches newlines, so `description: ` (an empty value) would
 * swallow the NEXT line and report e.g. `model: ...` as the description. That is how an empty
 * description used to look non-empty to this check.
 */
function fmRaw(body, key) {
  const match = new RegExp('^' + key + ':[ \t]*(.*)$', 'm').exec(body);
  return match ? match[1].trim() : undefined;
}

/** Split "provider/model:level" into its parts. */
function parseModelId(value) {
  let id = value;
  let level;
  const colon = id.lastIndexOf(':');
  if (colon > 0 && THINKING_LEVELS.includes(id.slice(colon + 1))) {
    level = id.slice(colon + 1);
    id = id.slice(0, colon);
  }
  const slash = id.indexOf('/');
  if (slash <= 0) return { error: 'model id has no provider prefix: ' + value };
  return { provider: id.slice(0, slash), modelId: id.slice(slash + 1), level, raw: value };
}

function resolveModel(registry, value) {
  const parsed = parseModelId(value);
  if (parsed.error) return { error: parsed.error };
  const provider = registry.providers && registry.providers[parsed.provider];
  if (!provider) return { error: 'provider not in models.json: ' + parsed.provider, parsed };
  const model = (provider.models || []).find((entry) => entry.id === parsed.modelId);
  if (!model) return { error: 'model not in models.json: ' + value, parsed };
  return { parsed, model, provider };
}

/**
 * True only for 127.0.0.0/8, ::1 and localhost. A prefix test on the URL string is not enough:
 * http://localhost.example.invalid/ also starts with "localhost" but is a remote host, so a
 * literal key stored against it is a real secret leak, not a local placeholder.
 */
function isLoopbackUrl(value) {
  if (typeof value !== 'string' || value === '') return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  // Protocol first: `ftp://127.0.0.1/v1` has a loopback host and is still not an endpoint any
  // client here can POST to. The old test looked only at the hostname, so the magpie check said
  // PASS while its own detail line called the URL "not an absolute http(s) URL".
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * The one string this script is allowed to print for a URL it cannot normalise.
 *
 * A fixed placeholder and not a cleaned-up version of the input: pattern-stripping is a guess
 * about where the secret sits, and the guesses kept losing - `alice hunter2@/v1` (a space stops
 * the `[^\s]*@` match), `?token=sekrit` (no host, so no query parser) and `http:///v1?token=...`
 * all came out with a synthetic credential intact. Nothing in an unparsable string can be
 * proven safe, so nothing of it is printed.
 */
const REDACTED_URL = '<url withheld: not an absolute http(s) URL>';

/**
 * A URL safe to print: normalised by the URL parser first, then userinfo and secret-shaped
 * query values are removed. The doctor reports URLs and lands in --json and in logs, so a
 * credential embedded in a URL must never be echoed back.
 *
 * Order matters: normalise, THEN redact. Redacting a raw string cannot work because the parser
 * and the string disagree about where the userinfo is (`alice:pw@host/v1` uses `alice:` as the
 * scheme and leaves `pw@host` in the path), and a string that does not parse at all (no host,
 * relative query, a space inside the userinfo) hides the secret from every regex that expects
 * the URL grammar. So: what parses is printed in the parser's own shape; what does not parse is
 * not printed at all. The query string and fragment are never printed either - see `redactUrl`.
 */

/**
 * Remove `user:password@` wherever it ended up in a printed string.
 *
 * The parser only treats it as userinfo in the authority. One slash short - `http:/h/v1/a:pw@x`,
 * or a query value like `?next=/a:pw@x` - and the same shape lands in the path or the query,
 * where `url.username = ''` does nothing. The printed form must never carry one, so every
 * `name:secret@` run is replaced, not just the one after `//`.
 */
function scrubUserinfo(text) {
  return String(text)
    .replace(/\/\/[^/?#\s]*@/g, '//<redacted>@')
    .replace(/[A-Za-z0-9._~%+-]+:[^\s/?#@]*@/g, '<redacted>@');
}

/**
 * Undo percent-encoding until the text stops changing.
 *
 * `%2540` is `%40` is `@`, so one decode pass is not enough to see a credential that was
 * encoded twice. Each successful round shortens the input, so reaching a fixed point terminates.
 */
function decodeRepeatedly(value) {
  let current = String(value === undefined || value === null ? '' : value);
  while (true) {
    let next;
    try {
      next = decodeURIComponent(current);
    } catch {
      return current;
    }
    if (next === current) return current;
    current = next;
  }
  return current;
}

/** Does this text contain the userinfo shape once percent-encoding is undone? */
// Whitespace is legal inside percent-encoded credentials. The decoded path is never printed,
// so conservatively treat every colon-to-@ run (including spaces and slashes) as userinfo.
const USERINFO_IN_TEXT = /\/\/[^@]*@|[^/:@]+:[^@]*@/;

/**
 * Decode every VALID percent escape and leave the rest literal - the decoder that cannot be
 * disarmed.
 *
 * `decodeURIComponent` throws on a single malformed escape, and `decodeRepeatedly` answers with
 * the input unchanged when that happens. One bad escape anywhere in the string therefore switched
 * the whole credential test off: `/%2F%2Falice%3Apw%40host/%ZZ/v1` printed its encoded userinfo in
 * the magpie line while the check reported PASS. This pass turns `%2F` into `/` whether or not
 * `%ZZ` exists, so a malformed sequence costs nothing.
 *
 * It works byte by byte (`String.fromCharCode`), not as UTF-8: the shapes being looked for -
 * `:`, `@`, `/` - are ASCII, and a multi-byte sequence can only produce extra bytes to scan.
 */
function decodePercentLeniently(value) {
  let current = String(value === undefined || value === null ? '' : value);
  while (true) {
    const next = current.replace(/%([0-9A-Fa-f]{2})/g, (match, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (next === current) return current;
    current = next;
  }
  return current;
}

/**
 * Does this text hide a `user:secret@` behind percent-encoding?
 *
 * A credential written as `%2F%2Falice%3Apw%40host` has no literal `:` or `@` for
 * `scrubUserinfo`, and the URL parser hands a path segment back exactly as encoded - that is how a
 * synthetic password reached --json while the magpie line stayed PASS. The `decoded !== raw` guard
 * also keeps the output shape for a literal `name:secret@` in a path: `scrubUserinfo` turns just
 * that run into `<redacted>@`, while only a credential invisible until decoded drops the segment.
 *
 * Two decoders, both required: the strict one (which is what a reader of the URL would get) and
 * the lenient one (which survives a malformed escape that makes the strict decoder give up).
 */
function hidesUserinfo(value) {
  const raw = String(value === undefined || value === null ? '' : value);
  const decoded = decodeRepeatedly(raw);
  if (decoded !== raw && USERINFO_IN_TEXT.test(decoded)) return true;
  const loose = decodePercentLeniently(raw);
  return loose !== raw && USERINFO_IN_TEXT.test(loose);
}

function redactUrl(value) {
  const text = String(value === undefined || value === null ? '' : value).trim();
  if (text === '') return 'no baseUrl';
  let url;
  try {
    url = new URL(text);
  } catch {
    return REDACTED_URL;
  }
  // `alice:pw@host/v1` parses as scheme `alice:` with no host, and every later string
  // operation on it would echo the password back. Only a real http(s) URL with a host is
  // worth printing; anything else gets the placeholder.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return REDACTED_URL;
  if (url.hostname === '') return REDACTED_URL;
  url.username = '';
  url.password = '';
  // Query string and fragment are dropped whole, not filtered.
  //
  // Every leak this line has had lived in them: `?token=…`, `?next=/alice:pw@x`,
  // `?next=%2F%2Falice%3Apw%40host`, `#access_token=…`, and percent-encoded userinfo in the path.
  // Each fix was a new guess about where the secret sits, and the next review found the next
  // guess wrong. A diagnostic needs scheme, host, port and path - nothing after `?` or `#` -
  // so the rule is now "print none of it" instead of "scrub what looks secret".
  url.search = '';
  url.hash = '';
  // A path segment may still hide userinfo behind percent-encoding; a segment that decodes to
  // one is not worth keeping, so the whole path becomes a placeholder.
  if (hidesUserinfo(url.pathname)) url.pathname = '/<redacted>';
  const shown = scrubUserinfo(url.toString());
  // Inspect the path, not the absolute URL: the scheme's colon plus a harmless @team
  // segment would otherwise look like user:password@ after decoding a Chinese path.
  if (hidesUserinfo(new URL(shown).pathname)) return REDACTED_URL;
  return shown;
}

/**
 * Host of a URL for a diagnostic line - never the raw input.
 *
 * A URL that fails to parse cannot be redacted by parsing it, and the credential check is
 * exactly where a `user:secret@host` string shows up, so a parse failure reports the error
 * kind and nothing else. The old code returned `base` on failure, which put a synthetic
 * password straight into --json.
 */
function safeHost(value) {
  const text = String(value === undefined || value === null ? '' : value);
  if (text === '') return 'no baseUrl';
  try {
    return new URL(text).hostname || 'no host';
  } catch (error) {
    const kind = error && error.code ? String(error.code) : 'not an absolute URL';
    return 'unparsable url (' + kind + ')';
  }
}

/** The URL's scheme, or a fixed word, for diagnostics that may not print the URL itself. */
function safeScheme(value) {
  try {
    const protocol = new URL(String(value === undefined || value === null ? '' : value)).protocol;
    return protocol || 'no scheme';
  } catch {
    return 'unparsable';
  }
}

/**
 * Redact an arbitrary message that may quote a URL: replace the exact url with its redacted
 * form, then strip any remaining `//user:pass@` userinfo. Used for fetch() errors, which quote
 * the request URL back verbatim.
 */
function redactUrlText(message, url, shown) {
  return scrubUserinfo(String(message).split(String(url)).join(String(shown)))
    // A message that rewrote the URL still carries `#access_token=...`-shaped fragments.
    .replace(/#[^\s"'`]*=[^\s"'`]*/g, '#<redacted>');
}

/**
 * The semver 2.0.0 grammar in one regex, used by the fallback (no `semver` package) path.
 *
 * The old fallback only asked for `x.y.z` plus an optional `[-+]anything` tail, so it accepted
 * versions npm rejects and rejected ranges npm accepts:
 *   - `0.49.12-rc.01` is NOT a version (a numeric prerelease identifier may not have a leading
 *     zero, semver.org §9), yet the fallback read it as `rc.1` and answered PASS where the
 *     installed `semver.satisfies` answers false;
 *   - `^0.49.12-rc.1+build` IS a valid range (build metadata is allowed, §10), yet the fallback's
 *     `(?:[-+][0-9A-Za-z.-]+)?` tail could not span `-rc.1+build` and called the range invalid.
 * Both rules are in the grammar, so the fallback stops guessing: prerelease and build metadata
 * are separate optional groups, and numeric identifiers must be `0` or start with 1-9.
 */
const SEMVER_STRICT = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parseVersionParts(value) {
  const match = SEMVER_STRICT.exec(String(value === undefined ? '' : value).trim());
  if (!match) return undefined;
  const core = [Number(match[1]), Number(match[2]), Number(match[3])];
  // npm semver rejects unsafe core integers and versions longer than its MAX_LENGTH.
  if (String(value).trim().length > 256 || core.some((part) => !Number.isSafeInteger(part))) return undefined;
  return { core, pre: match[4] };
}

// semver/classes/range.js strips build metadata before constructing comparators. Its
// MAX_LENGTH applies to installed versions and comparator versions after this stripping.
const stripRangeBuild = (value) => value.replace(/\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*/g, '');

function rangeUpperBound(start, kind) {
  if (kind === '~') return [start[0], start[1] + 1, 0];
  if (start[0] > 0) return [start[0] + 1, 0, 0];
  if (start[1] > 0) return [0, start[1] + 1, 0];
  return [0, 0, start[2] + 1];
}

function parseVersion(value) {
  const parts = parseVersionParts(value);
  return parts ? parts.core : undefined;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/**
 * semver's prerelease ordering (https://semver.org/#spec-item-11).
 *
 * Numeric identifiers compare numerically and sort below alphanumeric ones; a shorter list sorts
 * below a longer one that starts with it. The old fallback compared the two prerelease strings
 * for equality, which is wrong in both directions: `0.49.12-rc.4` DOES satisfy `^0.49.12-rc.3`
 * (semver.satisfies says true, the doctor said FAIL) while `0.49.13-rc.3` does NOT satisfy
 * `~0.49.12-rc.3` (semver says false, the doctor said PASS).
 */
function comparePrerelease(a, b) {
  const left = String(a).split('.');
  const right = String(b).split('.');
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    if (i >= left.length) return -1;
    if (i >= right.length) return 1;
    const leftNumeric = /^\d+$/.test(left[i]);
    const rightNumeric = /^\d+$/.test(right[i]);
    if (leftNumeric && rightNumeric) {
      const l = Number(left[i]);
      const r = Number(right[i]);
      if (l !== r) return l < r ? -1 : 1;
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (left[i] !== right[i]) {
      return left[i] < right[i] ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Does the installed version satisfy the declared range?
 *
 * When the installed `semver` package is available it answers the question with npm's own
 * implementation: `>=9.0.0 <10.0.0` against an installed `0.49.12` is false, and reporting that
 * as "comparison not supported" (the old fall-through) meant a doctor PASS on a deployment
 * whose vendored package does not satisfy its own manifest.
 *
 * The hand-rolled matcher below stays as a fallback for the four forms vendor/package.json can
 * contain; it reports checked:false for anything else, which the caller prints as unverified
 * rather than treating as fine.
 *
 * Syntax is a separate question, answered by `rangeSyntaxProblem` below.
 */
function satisfiesRange(version, range, semver) {
  let spec = String(range === undefined || range === null ? '' : range).trim();
  if (semver && spec !== '' && semver.validRange(spec) !== null) {
    const installed = String(version === undefined || version === null ? '' : version).trim();
    if (semver.valid(installed) === null) {
      return { checked: true, ok: false, why: 'installed version ' + JSON.stringify(version) + ' is not a semver version' };
    }
    const ok = semver.satisfies(installed, spec);
    return { checked: true, ok, why: ok ? '' : 'not in ' + spec + ' (semver.satisfies is false)' };
  }
  spec = stripRangeBuild(spec);
  const installedParts = parseVersionParts(version);
  if (!installedParts) {
    // Same wording as the semver branch above: the fallback has to reach the same verdict for
    // a version npm calls invalid (`0.49.12-rc.01`), not a PASS and not a "cannot compare".
    return { checked: true, ok: false, why: 'installed version ' + JSON.stringify(version) + ' is not a semver version' };
  }
  const v = installedParts.core;
  const specParts = parseVersionParts(spec.replace(/^(?:\^|~|>=)\s*/, ''));
  const specPre = specParts ? specParts.pre : undefined;
  const specCore = specParts ? specParts.core : undefined;
  // npm's default rule: a prerelease version satisfies a range only when the range names a
  // prerelease itself. parseVersion() used to drop `-beta.1`, so `0.49.12-beta.1` looked equal
  // to `0.49.12` and the fallback said PASS where the installed semver.satisfies says false.
  if (installedParts.pre !== undefined && specPre === undefined) {
    return {
      checked: true,
      ok: false,
      why: 'is a prerelease (' + String(version).trim() + ') and ' + spec + ' excludes prereleases',
    };
  }
  if (installedParts.pre !== undefined && specPre !== undefined) {
    // The second half of npm's rule: the comparator must be on the same [major, minor, patch]
    // tuple as the installed prerelease. `~0.49.12-rc.3` therefore does not reach
    // `0.49.13-rc.3`, even though 0.49.13 is numerically inside the tilde range.
    if (compareVersions(v, specCore) !== 0) {
      return {
        checked: true,
        ok: false,
        why: 'prerelease ' + String(version).trim() + ' does not share the x.y.z of ' + spec
          + ' (' + specCore.join('.') + ' vs ' + v.join('.') + '); npm only matches a prerelease'
          + ' against a comparator on the same x.y.z',
      };
    }
    // Same tuple, name <= installed: `0.49.12-rc.4` is inside `^0.49.12-rc.3`, and the exact
    // equality the old code demanded is what turned that PASS into a FAIL.
    if (comparePrerelease(installedParts.pre, specPre) < 0) {
      return {
        checked: true,
        ok: false,
        why: 'prerelease ' + String(version).trim() + ' sorts below the ' + specPre
          + ' named by ' + spec,
      };
    }
  }
  const base = (text) => parseVersion(text);
  const caret = /^\^\s*(.+)$/.exec(spec);
  const tilde = /^~\s*(.+)$/.exec(spec);
  const gte = /^>=\s*(.+)$/.exec(spec);
  if (caret) {
    const start = base(caret[1]);
    if (!start) return { checked: false };
    const upper = rangeUpperBound(start, '^');
    const ok = compareVersions(v, start) >= 0 && compareVersions(v, upper) < 0;
    return { checked: true, ok, why: ok ? '' : 'not in ^' + caret[1] + ' (<' + upper.join('.') + ')' };
  }
  if (tilde) {
    const start = base(tilde[1]);
    if (!start) return { checked: false };
    const upper = rangeUpperBound(start, '~');
    const ok = compareVersions(v, start) >= 0 && compareVersions(v, upper) < 0;
    return { checked: true, ok, why: ok ? '' : 'not in ~' + tilde[1] + ' (<' + upper.join('.') + ')' };
  }
  if (gte) {
    const start = base(gte[1]);
    if (!start) return { checked: false };
    const ok = compareVersions(v, start) >= 0;
    return { checked: true, ok, why: ok ? '' : 'below >=' + gte[1] };
  }
  const exact = base(spec);
  if (!exact) return { checked: false };
  // An exact comparator pins the prerelease as well: `0.49.12-rc.3` must not be satisfied by the
  // release `0.49.12`. The old comparison looked only at the numeric triple, so a deployment
  // running the release of a version that was declared as an rc passed the doctor.
  const samePre = String(installedParts.pre) === String(specPre);
  const ok = compareVersions(v, exact) === 0 && samePre;
  return {
    checked: true,
    ok,
    why: ok ? '' : (compareVersions(v, exact) === 0
      ? 'is ' + String(version).trim() + ', not the prerelease ' + spec + ' the range pins'
      : 'not exactly ' + spec),
  };
}

/**
 * The installed `semver` parser, or undefined when it is not on this machine.
 *
 * It is a real dependency of the npm tree (npm/node_modules/semver, 7.8.5), so a declared
 * range can be judged by the same grammar npm uses instead of a hand-rolled subset.
 */
function loadSemver(agent) {
  try {
    const resolveFrom = createRequire(path.join(agent, 'noop.js'));
    const loaded = resolveFrom(path.join(agent, 'npm', 'node_modules', 'semver'));
    return typeof loaded.validRange === 'function' ? loaded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The installed pi-subagents frontmatter parser, or undefined when the package is not installed.
 *
 * Role files are consumed by pi-subagents (`loadAgentsFromDefinitionFiles`,
 * src/agents/agents.js:1915), so its parser - not a second YAML guess - has to decide whether a
 * role has a description. Two block-scalar shapes broke the regex version: `description: |`
 * with an empty block is an empty string to the loader (role skipped, doctor said PASS), and
 * `description:` followed by an indented body is a real description to the loader (doctor said
 * FAIL). Reading the loader's own module makes the two conclusions identical by construction.
 */
async function loadSubagentsFrontmatter(agent) {
  const file = path.join(agent, 'npm', 'node_modules', 'pi-subagents', 'src', 'agents', 'frontmatter.js');
  if (!exists(file)) return undefined;
  try {
    const mod = await import(pathToFileURL(file).href);
    return typeof mod.parseFrontmatter === 'function' ? mod.parseFrontmatter : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Is the declared range syntactically a semver range at all? Returns '' when it is.
 *
 * Without this, `"@cortexkit/pi-magic-context": "not-a-valid-range"` passed: parseVersion()
 * returned undefined, satisfiesRange() answered checked:false, and "unverified" was silently
 * treated as fine. A dependency range npm cannot parse is a FAIL, not a note.
 */
function rangeSyntaxProblem(range, semver) {
  const spec = String(range === undefined || range === null ? '' : range).trim();
  if (spec === '') return 'is empty; a dependency range must be semver';
  if (semver) return semver.validRange(spec) === null ? 'is not a valid semver range' : '';
  // No semver package: accept exactly the four forms satisfiesRange can compare, and call
  // anything else invalid rather than "unverified" (that is how the bug above got through).
  // The version part is the full semver grammar, so `^0.49.12-rc.1+build` is valid here too.
  const parts = parseVersionParts(stripRangeBuild(spec).replace(/^(?:\^|~|>=)\s*/, ''));
  if (parts) {
    // semver expands ^ and ~ into an exclusive upper comparator. That generated version
    // must be valid too: ^MAX_SAFE_INTEGER.0.0 overflows even with a valid lower bound.
    const upper = /^[~^]/.test(spec) ? rangeUpperBound(parts.core, spec[0]) : [];
    if (upper.every(Number.isSafeInteger)) return '';
  }
  return 'is not a valid semver range (without the semver package only x.y.z, ^x.y.z, ~x.y.z and >=x.y.z are accepted)';
}

/**
 * Published output dimensions of the embedding models this deployment can point at.
 * The probe only sees the length of one vector, so without this table a unit answering with
 * 1 number - or with 384 strings - would look healthy while memory search silently degrades.
 * Matched case-insensitively on a substring, so `Xenova/...` and bare repo names both work.
 */
const EMBEDDING_DIMENSIONS = [
  ['paraphrase-multilingual-minilm-l12-v2', 384],
  ['multilingual-e5-small', 384],
  ['multilingual-e5-base', 768],
  ['multilingual-e5-large', 1024],
];

function expectedEmbeddingDimension(model) {
  const name = String(model === undefined || model === null ? '' : model).toLowerCase();
  const hit = EMBEDDING_DIMENSIONS.find((entry) => name.includes(entry[0]));
  return hit ? hit[1] : undefined;
}

// ---------------------------------------------------------------- checks

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(USAGE);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  const home = path.resolve(opts.home || process.env.HOME || '');
  const agent = path.resolve(opts.agentDir || DEFAULT_AGENT_DIR);
  const enabled = new Set(opts.modules);
  const results = [];
  const add = (status, label, detail) => results.push({ status, label, detail: detail || '' });
  const guard = (fn) => {
    try {
      fn();
    } catch (error) {
      add('FAIL', 'doctor crashed in a check', String(error && error.message ? error.message : error));
    }
  };
  // Two checks need to await (importing the resident-memory core module, probing the
  // embedding unit). They keep their place in the output because the caller awaits them.
  const guardAsync = async (fn) => {
    try {
      await fn();
    } catch (error) {
      add('FAIL', 'doctor crashed in a check', String(error && error.message ? error.message : error));
    }
  };
  // --modules gates whole groups of checks, so a module run is not silently the same
  // 23 checks every time: core covers Pi/config, memory covers Magic Context, magpie
  // covers the model route to the local Magpie service.
  const runIn = (module, fn) => {
    if (enabled.has(module)) guard(fn);
  };
  const runCore = (fn) => runIn('core', fn);
  const runCoreAsync = async (fn) => {
    if (enabled.has('core')) await guardAsync(fn);
  };
  const runMemory = (fn) => runIn('memory', fn);
  const runMagpie = (fn) => runIn('magpie', fn);
  const runMemoryAsync = async (fn) => {
    if (enabled.has('memory')) await guardAsync(fn);
  };

  // Both Magic Context config copies that this deployment keeps in sync.
  const mcConfigCopies = () => [
    path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'cortexkit', 'magic-context.jsonc'),
    path.join(agent, 'magic-context-config', 'cortexkit', 'magic-context.jsonc'),
  ].filter((file, index, all) => all.indexOf(file) === index);

  const settingsPath = path.join(agent, 'settings.json');
  const settingsParsed = tryParse(settingsPath);
  const settings = settingsParsed.value || {};
  // Loaded once: the role-files check judges descriptions with the loader's own parser.
  const subagentsFrontmatter = await loadSubagentsFrontmatter(agent);

  runCore(() => add('PASS', 'platform', process.platform + '-' + process.arch));

  // 1. Pi binary. Read-only: --version only prints.
  runCore(() => {
    let version;
    try {
      version = execFileSync('pi', ['--version'], {
        encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (error) {
      const reason = error && error.message ? error.message.split('\n')[0] : String(error);
      add('FAIL', 'pi binary', 'pi --version failed (' + reason + '); check PATH');
      return;
    }
    add('PASS', 'pi version', version);
  });

  // 2. settings.json structure
  runCore(() => {
    if (settingsParsed.error) {
      add('FAIL', 'settings.json', settingsParsed.error + ' at ' + settingsPath);
      return;
    }
    add('PASS', 'settings.json', 'parsed');
  });

  // 3. Declared packages resolve on disk, with the declared version
  runCore(() => {
    const declared = settings.packages;
    if (!Array.isArray(declared) || declared.length === 0) {
      add('FAIL', 'packages installed', 'settings.json declares no packages');
      return;
    }
    const missing = [];
    const drifted = [];
    for (const entry of declared) {
      const source = typeof entry === 'string' ? entry : entry && entry.source;
      if (typeof source !== 'string') {
        missing.push(String(source));
        continue;
      }
      if (!source.startsWith('npm:')) {
        const target = source.replace('{{HOME}}', home).replace('{{AGENT_DIR}}', agent);
        if (!exists(path.resolve(agent, target))) missing.push(source);
        continue;
      }
      const rest = source.slice(4);
      const cut = rest.startsWith('@') ? rest.indexOf('@', rest.indexOf('/') + 1) : rest.lastIndexOf('@');
      const name = cut > 0 ? rest.slice(0, cut) : rest;
      const wanted = cut > 0 ? rest.slice(cut + 1) : undefined;
      const pkg = tryParse(path.join(agent, 'npm', 'node_modules', name, 'package.json'));
      if (!pkg.value) missing.push(name + ' (' + (pkg.error || 'not installed') + ')');
      else if (wanted && pkg.value.version !== wanted) {
        drifted.push(name + ': installed ' + pkg.value.version + ', settings ' + wanted);
      }
    }
    if (missing.length > 0) add('FAIL', 'packages installed', 'missing: ' + missing.join(', '));
    else if (drifted.length > 0) add('WARN', 'packages installed', drifted.join('; '));
    else add('PASS', 'packages installed', declared.length + ' packages match settings.json');
  });

  runCore(() => {
    const identity = verifyIdentity(agent);
    add(identity.ok ? 'PASS' : 'FAIL', 'pi-knowledge identity', identity.detail);
  });

  // 4. Default model and thinking level resolve in the registry
  runCore(() => {
    const registry = tryParse(path.join(agent, 'models.json'));
    if (!registry.value) {
      add('FAIL', 'models.json', registry.error + ' at ' + path.join(agent, 'models.json'));
      return;
    }
    const problems = [];
    const model = settings.defaultModel;
    const level = settings.defaultThinkingLevel;
    if (!model) problems.push('settings.defaultModel is not set');
    else {
      // settings.json stores the model id without its provider; models.json keys by provider.
      const providers = registry.value.providers || {};
      const qualified = providers[String(model).split('/')[0]]
        ? model
        : (settings.defaultProvider ? settings.defaultProvider + '/' + model : model);
      const resolved = resolveModel(registry.value, qualified);
      if (resolved.error) problems.push(resolved.error);
      else if (level) {
        if (resolved.model.reasoning === false && level !== 'off') {
          problems.push('defaultThinkingLevel ' + level + ' on a model without reasoning');
        }
        const map = resolved.model.thinkingLevelMap;
        if (map && Object.keys(map).length > 0) {
          if (!(level in map) || map[level] === null) {
            problems.push('defaultThinkingLevel ' + level + ' is unsupported by ' + qualified + ' (null in its thinkingLevelMap)');
          }
        }
      }
    }
    if (problems.length === 0) add('PASS', 'default model', model + ' / ' + (level || 'unset'));
    else add('FAIL', 'default model', problems.join('; '));
  });

  // 5. Required files
  runCore(() => {
    const missing = CORE_FILES.filter((rel) => {
      const text = read(path.join(agent, rel));
      return text === undefined || text.trim() === '';
    });
    const agentsDir = path.join(agent, 'agents');
    const agentFiles = exists(agentsDir)
      ? fs.readdirSync(agentsDir).filter((name) => name.endsWith('.md'))
      : [];
    if (agentFiles.length === 0) missing.push('agents/*.md');
    for (const name of agentFiles) {
      if ((read(path.join(agentsDir, name)) || '').trim() === '') missing.push('agents/' + name + ' (empty)');
    }
    if (missing.length === 0) {
      add('PASS', 'core files', CORE_FILES.length + ' files and ' + agentFiles.length + ' agent role(s) present');
    } else {
      add('FAIL', 'core files', 'missing or empty: ' + missing.join(', '));
    }
  });

  // 6. No unresolved placeholders
  runCore(() => {
    const offenders = [];
    const targets = PLACEHOLDER_FILES.map((rel) => path.join(agent, rel));
    const agentsDir = path.join(agent, 'agents');
    if (exists(agentsDir)) {
      for (const name of fs.readdirSync(agentsDir)) {
        if (name.endsWith('.md')) targets.push(path.join(agentsDir, name));
      }
    }
    let checked = 0;
    for (const file of targets) {
      const text = read(file);
      if (text === undefined) continue;
      checked += 1;
      const found = text.match(/\{\{[A-Z0-9_]+\}\}/g);
      if (found) offenders.push(path.relative(agent, file) + ': ' + [...new Set(found)].join(' '));
    }
    if (offenders.length === 0) add('PASS', 'placeholders resolved', checked + ' file(s) checked');
    else add('FAIL', 'placeholders resolved', offenders.join('; '));
  });

  // 7. Agent roles: a model is required here (local convention, unlike akis-pi),
  //    it must resolve in models.json, and the thinking level must be supported.
  runCore(() => {
    const agentsDir = path.join(agent, 'agents');
    if (!exists(agentsDir)) {
      add('FAIL', 'subagent roles', 'no agents directory at ' + agentsDir);
      return;
    }
    const registry = tryParse(path.join(agent, 'models.json')).value || { providers: {} };
    // Model defaults may live in settings instead of the role file. pi-subagents ranks
    // `subagents.agentOverrides.<name>.model` ABOVE the agent's own frontmatter `model`
    // (npm/node_modules/pi-subagents/docs/models.md:14), so the override is what actually runs.
    const subagentsSettings = settings.subagents && typeof settings.subagents === 'object'
      && !Array.isArray(settings.subagents) ? settings.subagents : {};
    const roleOverrides = subagentsSettings.agentOverrides && typeof subagentsSettings.agentOverrides === 'object'
      && !Array.isArray(subagentsSettings.agentOverrides) ? subagentsSettings.agentOverrides : {};
    const names = fs.readdirSync(agentsDir).filter((name) => name.endsWith('.md'));
    const problems = [];
    const notes = [];
    const levels = [];
    const sources = [];
    const unknownTools = new Set();
    const unknownBudgetTools = new Set();
    for (const name of names) {
      const text = read(path.join(agentsDir, name)) || '';
      const body = frontmatter(text);
      const rel = 'agents/' + name;
      if (!body) {
        problems.push(rel + ': no frontmatter');
        continue;
      }
      const roleName = name.replace(/\.md$/, '');
      const override = roleOverrides[roleName];
      const overrideModel = override && typeof override === 'object' && !Array.isArray(override)
        && typeof override.model === 'string' && override.model.trim() !== ''
        ? override.model.trim() : undefined;
      const frontmatterModel = fmField(body, 'model');
      const model = overrideModel ? [overrideModel] : frontmatterModel;
      const modelSource = overrideModel ? 'settings.subagents.agentOverrides' : 'model: line';
      if (!model || model.length === 0) {
        problems.push(rel + ': no model: line and no subagents.agentOverrides.' + roleName + '.model'
          + ' (local convention requires one of the two)');
      } else {
        const resolved = resolveModel(registry, model[0]);
        if (resolved.error) {
          problems.push(rel + ': ' + resolved.error);
        } else {
          sources.push(roleName + ' <- ' + modelSource);
          const declared = fmField(body, 'thinking');
          const effective = (declared && declared[0]) || resolved.parsed.level;
          if (effective) {
            if (!THINKING_LEVELS.includes(effective)) {
              problems.push(rel + ': unknown thinking level ' + effective);
            } else if (resolved.model.reasoning === false && effective !== 'off') {
              problems.push(rel + ': thinking ' + effective + ' on a model without reasoning');
            } else {
              const map = resolved.model.thinkingLevelMap;
              if (!map || Object.keys(map).length === 0) {
                notes.push(name + ' (' + model[0] + '): registry has no level map, level passed through');
              } else if (!(effective in map) || map[effective] === null) {
                // A WARN, not a FAIL: the role still runs, but the level is a silent no-op.
                levels.push(rel + ': thinking ' + effective + ' is unsupported by ' + model[0]
                  + ' (null in its thinkingLevelMap), so it has no effect');
              }
            }
          }
        }
      }
      const tools = fmField(body, 'tools');
      if (!tools || tools.length === 0) {
        problems.push(rel + ': no tools: allowlist');
      } else {
        for (const tool of tools) {
          if (/^mcp:/.test(tool)) continue;
          if (!/^[a-z][a-z0-9_:]*$/.test(tool)) problems.push(rel + ': malformed tool name ' + JSON.stringify(tool));
          else if (!KNOWN_TOOLS.has(tool)) unknownTools.add(name + ':' + tool);
        }
      }

      // toolBudget must be inline JSON and must satisfy the validator the installed
      // pi-subagents runs at load time (npm/node_modules/pi-subagents/src/runs/shared/tool-budget.js):
      // an object with hard >= 1, optional soft of 1..hard, and block that is "*" or a
      // non-empty array of non-empty tool names. Anything else makes the run refuse to start.
      const budget = fmRaw(body, 'toolBudget');
      if (budget) {
        let parsedBudget;
        let isJson = true;
        try {
          parsedBudget = JSON.parse(budget);
        } catch {
          isJson = false;
          problems.push(rel + ': toolBudget is not inline JSON (' + budget + ')');
        }
        if (isJson) {
          if (!parsedBudget || typeof parsedBudget !== 'object' || Array.isArray(parsedBudget)) {
            problems.push(rel + ': toolBudget must be an object with hard and optional soft/block');
          } else {
            const hard = parsedBudget.hard;
            const soft = parsedBudget.soft;
            if (!Number.isInteger(hard) || hard < 1) {
              problems.push(rel + ': toolBudget.hard must be an integer >= 1');
            }
            if (soft !== undefined) {
              if (!Number.isInteger(soft) || soft < 1) problems.push(rel + ': toolBudget.soft must be an integer >= 1');
              else if (Number.isInteger(hard) && soft > hard) {
                problems.push(rel + ': toolBudget.soft must be <= toolBudget.hard');
              }
            }
            const block = parsedBudget.block;
            if (block !== undefined && block !== '*') {
              if (!Array.isArray(block) || block.length === 0) {
                problems.push(rel + ': toolBudget.block must be "*" or a non-empty array of tool names');
              } else if (block.some((item) => typeof item !== 'string' || item.trim() === '')) {
                problems.push(rel + ': toolBudget.block entries must be non-empty strings');
              } else {
                for (const tool of block) {
                  const name_ = tool.trim();
                  if (!KNOWN_TOOLS.has(name_)) unknownBudgetTools.add(name + ':' + name_);
                }
              }
            }
          }
        }
      }

      // Nested delegation: allowedAgents must name roles that exist in this directory.
      const allowed = fmField(body, 'allowedAgents');
      if (allowed && allowed.length > 0) {
        for (const target of allowed) {
          if (!names.includes(target + '.md')) problems.push(rel + ': allowedAgents names a missing role: ' + target);
        }
        if (!(tools || []).includes('subagent')) {
          problems.push(rel + ': allowedAgents without the subagent tool grants nothing');
        }
      }
    }
    if (problems.length > 0) add('FAIL', 'subagent roles', problems.join('; '));
    else add('PASS', 'subagent roles', names.length + ' role(s): every model resolves in models.json ('
      + sources.join(', ') + ')');
    if (levels.length > 0) add('WARN', 'agent thinking level drift', levels.join('; '));
    if (unknownTools.size > 0) {
      add('WARN', 'agent tools unknown', [...unknownTools].join(', ') + ' (extend KNOWN_TOOLS if a package added them)');
    }
    if (unknownBudgetTools.size > 0) {
      add('WARN', 'toolBudget unknown tools', [...unknownBudgetTools].join(', ')
        + ' (pi-subagents accepts any name, but a typo silently blocks nothing)');
    }
    if (notes.length > 0) add('PASS', 'thinking passthrough', notes.join('; '));
  });

  // 8. Permission gate: @gotgenes/pi-permission-system replaced the archived pi-approval on
  //    2026-12-02. Both halves are hard requirements:
  //      - the package must be installed under npm/node_modules. A missing provider is not a
  //        broken check, it is a shell with no interception at all, and nothing else in this
  //        script would notice;
  //      - its config must declare `shellTools.exec_command`. That is how the extension learns
  //        which argument of the shell tool holds the command string; without it the AST rules
  //        are matched against the whole tool input and stop lining up with the command.
  runCore(() => {
    const packageDir = path.join(agent, 'npm', 'node_modules', '@gotgenes', 'pi-permission-system');
    const pkg = tryParse(path.join(packageDir, 'package.json'));
    if (!pkg.value) {
      add('FAIL', 'permission system', 'not installed at ' + packageDir + ' (' + (pkg.error || 'missing')
        + '); exec_command would run with no permission gate at all');
      return;
    }
    const configFile = path.join(agent, 'extensions', 'pi-permission-system', 'config.json');
    // Strict JSON, object root: the extension calls JSON.parse on this file, so a trailing
    // comma or a [] root is a load failure, not the JSONC this repo allows for the MC config.
    const parsed = tryParseStrict(configFile);
    if (!parsed.value) {
      add('FAIL', 'permission system', 'v' + String(pkg.value.version || '?')
        + ' installed, but ' + (parsed.error || 'unparsable') + ' at ' + configFile);
      return;
    }
    const problems = [];
    const shellTools = parsed.value.shellTools;
    const exec = shellTools && typeof shellTools === 'object' ? shellTools.exec_command : undefined;
    if (!exec || typeof exec !== 'object' || Array.isArray(exec)) {
      problems.push('shellTools.exec_command is missing (the ' + String(pkg.value.version || '?')
        + ' shell adapter cannot find the command string without it)');
    } else if (typeof exec.commandArgument !== 'string' || exec.commandArgument.trim() === '') {
      problems.push('shellTools.exec_command.commandArgument names no argument');
    }
    if (!parsed.value.permission || typeof parsed.value.permission !== 'object') {
      problems.push('the permission block is missing, so no rule can match');
    }
    if (problems.length > 0) add('FAIL', 'permission system', problems.join('; '));
    else {
      add('PASS', 'permission system', '@gotgenes/pi-permission-system@' + pkg.value.version
        + ' shellTools.exec_command.commandArgument=' + exec.commandArgument
        + ' workdirArgument=' + String(exec.workdirArgument === undefined ? '(none)' : exec.workdirArgument));
    }
  });

  // 8a. What the gate actually decides, reported instead of judged. A `write_stdin: ask` that
  //     nobody notices is a shell that looks gated while interactive input runs unconfirmed, and
  //     `permission["*"]` is the fallback for every tool without a rule of its own.
  runCore(() => {
    const configFile = path.join(agent, 'extensions', 'pi-permission-system', 'config.json');
    const parsed = tryParseStrict(configFile);
    const permission = parsed.value && parsed.value.permission;
    if (!permission || typeof permission !== 'object') {
      add('WARN', 'permission rules', 'no permission block to summarise in ' + configFile);
      return;
    }
    const pathWrite = permission.path_write && typeof permission.path_write === 'object'
      ? Object.keys(permission.path_write) : [];
    const rule = (name) => (typeof permission[name] === 'string' ? permission[name] : 'unset');
    add('PASS', 'permission rules', 'fallback=' + rule('*')
      + ' pty_session=' + rule('pty_session')
      + ' write_stdin=' + rule('write_stdin')
      + ' path_write=' + pathWrite.length + ' rule(s)'
      + (pathWrite.length > 0 ? ' (' + pathWrite.slice(0, 4).join(', ') + (pathWrite.length > 4 ? ', …' : '') + ')' : ''));
  });

  // 8b. The sandbox the shell runs behind. `bwrap` is REQUIRED now - without it exec_command
  //     either runs unsandboxed or refuses to start, and neither is visible from settings.json.
  //     rtk stays optional and keeps its own check (22) because it only compacts output.
  runCore(() => {
    const problems = [];
    let bwrapVersion = '';
    try {
      bwrapVersion = execFileSync('bwrap', ['--version'], {
        encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch (error) {
      const reason = error && error.message ? error.message.split('\n')[0] : String(error);
      problems.push('bwrap is not executable (' + reason + '); exec_command has no sandbox');
    }
    if (problems.length > 0) add('FAIL', 'bwrap sandbox', problems.join('; '));
    else add('PASS', 'bwrap sandbox', bwrapVersion);
  });

  // 8c. pi-codex-exec is the local extension behind exec_command/pty_session/write_stdin, and
  //     `zigpty` is its native PTY addon. A missing prebuild still imports cleanly and only
  //     fails when a session is opened, so the import is not the test: `hasNative` must be true.
  await runCoreAsync(async () => {
    const packageDir = path.join(home, '.pi', 'vendor', 'pi-codex-exec');
    const pkg = tryParse(path.join(packageDir, 'package.json'));
    if (!pkg.value) {
      add('FAIL', 'pi-codex-exec', 'not installed at ' + packageDir + ' (' + (pkg.error || 'missing')
        + '); exec_command/pty_session/write_stdin have no provider');
      return;
    }
    const zigpty = path.join(packageDir, 'node_modules', 'zigpty', 'dist', 'index.mjs');
    if (!exists(zigpty)) {
      add('FAIL', 'pi-codex-exec', 'v' + String(pkg.value.version || '?') + ' is present but zigpty is not at '
        + zigpty + '; no PTY can be opened');
      return;
    }
    let mod;
    try {
      mod = await import(pathToFileURL(zigpty).href);
    } catch (error) {
      add('FAIL', 'pi-codex-exec', 'zigpty cannot be loaded ('
        + (error && error.message ? error.message.split('\n')[0] : String(error)) + ')');
      return;
    }
    if (mod.hasNative !== true) {
      add('FAIL', 'pi-codex-exec', 'v' + String(pkg.value.version || '?') + ' loaded zigpty but hasNative='
        + JSON.stringify(mod.hasNative) + '; the native addon for ' + process.platform + '-' + process.arch
        + ' was not built, so every exec_command PTY call would fail');
      return;
    }
    add('PASS', 'pi-codex-exec', 'v' + String(pkg.value.version || '?') + ', zigpty 0.1.6 native addon loads (hasNative=true)');
  });

  // 8d. The local PDF parse service behind fetch_content (web-search.json pdf.endpointUrl).
  //     A non-loopback endpoint is refused before any request: this script must not ship a URL
  //     off the machine because a config was edited. A stopped unit is a WARN, like the
  //     embedding unit - Pi keeps working and fetch_content falls back to another provider.
  await runCoreAsync(async () => {
    const config = tryParseStrict(path.join(agent, 'web-search.json')).value || {};
    const endpoint = config.pdf && typeof config.pdf.endpointUrl === 'string' ? config.pdf.endpointUrl : '';
    if (endpoint.trim() === '') {
      add('WARN', 'pdf parse service', 'web-search.json sets no pdf.endpointUrl; PDFs go through the fallback provider');
      return;
    }
    let url;
    try {
      url = new URL(endpoint);
    } catch {
      add('FAIL', 'pdf parse service', 'pdf.endpointUrl is not a URL: ' + redactUrl(endpoint));
      return;
    }
    const health = new URL('/health', url.origin).toString();
    const shown = redactUrl(health);
    if (!isLoopbackUrl(health)) {
      add('FAIL', 'pdf parse service', 'refusing to probe a non-loopback endpoint ' + shown
        + ' (only 127.0.0.0/8, ::1 and localhost are allowed; no request was sent)');
      return;
    }
    let response;
    try {
      response = await fetch(health, {
        method: 'GET', headers: { accept: 'application/json' }, redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      const reason = redactUrlText(String(error && error.message ? error.message : error).split('\n')[0], health, shown);
      add('WARN', 'pdf parse service', 'no answer from ' + shown + ' (' + reason + ')'
        + '; the pi-pdf-parse unit may simply not be running');
      return;
    }
    if (!response.ok) {
      add('WARN', 'pdf parse service', shown + ' answered HTTP ' + response.status
        + '; the unit is up but not healthy');
      return;
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    if (payload && payload.ok === true) add('PASS', 'pdf parse service', shown + ' answers {"ok": true}');
    else if (payload && payload.ok === false) add('FAIL', 'pdf parse service', shown + ' reports ok=false');
    else add('WARN', 'pdf parse service', shown + ' answered 2xx without an {"ok": …} body');
  });

  // 9. The two prompts are injected every turn: each has a hard BYTE budget (`wc -c` is the
  //    command the docs quote, and a Chinese character costs three bytes on the wire). Both are
  //    checked separately so a file that grew past its own budget is named on its own line.
  runCore(() => {
    for (const [label, name, budget] of [
      ['AGENTS.md budget', 'AGENTS.md', AGENTS_MD_BUDGET],
      ['APPEND_SYSTEM.md budget', 'APPEND_SYSTEM.md', APPEND_SYSTEM_BUDGET],
    ]) {
      const file = path.join(agent, name);
      const text = read(file);
      if (text === undefined) {
        add('FAIL', label, 'missing at ' + file);
        continue;
      }
      const bytes = Buffer.byteLength(text, 'utf8');
      if (bytes > budget) {
        add('WARN', label, bytes + ' B > ' + budget + ' B; it is injected on every turn and every child launch');
      } else {
        add('PASS', label, bytes + ' B of ' + budget + ' B');
      }
    }
  });

  // 10. settings.extensions paths must be real, distinct extension entries. An empty string
  //     or a bare "+" resolves to the agent directory itself, which used to be counted as a
  //     valid loaded path: nothing is loaded there, the entry is simply dead weight.
  runCore(() => {
    const list = settings.extensions;
    if (!Array.isArray(list)) {
      add('WARN', 'extensions paths', 'settings.json has no extensions list');
      return;
    }
    const problems = [];
    const excluded = [];
    let loaded = 0;
    for (const entry of list) {
      const text = String(entry === undefined || entry === null ? '' : entry);
      if (text.trim() === '') {
        problems.push('an empty string entry (it resolves to the agent directory, not an extension)');
        continue;
      }
      if (text.startsWith('-')) {
        excluded.push(text.slice(1));
        continue;
      }
      const bare = text.replace(/^\+/, '');
      const target = bare.replace('{{HOME}}', home).replace('{{AGENT_DIR}}', agent);
      if (target.trim() === '') {
        problems.push(JSON.stringify(text) + ' names no path (it resolves to the agent directory)');
        continue;
      }
      const resolved = path.resolve(agent, target.replace(/^~(?=\/|$)/, home));
      if (resolved === agent) {
        problems.push(JSON.stringify(text) + ' resolves to the agent directory itself (' + agent
          + '), which is not an extension entry point');
        continue;
      }
      loaded += 1;
      if (!exists(resolved)) problems.push(JSON.stringify(text) + ' does not exist (' + resolved + ')');
    }
    if (problems.length > 0) add('FAIL', 'extensions paths', problems.join('; '));
    else {
      add('PASS', 'extensions paths', loaded + ' path(s) resolve'
        + (excluded.length > 0 ? '; excluded: ' + excluded.join(', ') : ''));
    }
  });

  // 11. Role files: agents/*.md are the files settings never lists but the subagent tool
  //     routes by name, so the `name:` line has to match the file name. A file renamed on
  //     disk but not inside its frontmatter silently stops being addressable.
  //     `description` is required too: pi-subagents 0.83.0 skips a role outright when either
  //     field is missing (`loadAgentsFromDefinitionFiles`, src/agents/agents.js:1915:
  //     `if (!frontmatter.name || !frontmatter.description) continue;`), so a role file
  //     without a description is invisible to the subagent tool instead of merely unlabeled.
  //     The verdict comes from that loader's parser (loadSubagentsFrontmatter), so
  //     `description: |` with an empty block and an indented body are judged the way the
  //     loader judges them instead of by a second, divergent YAML guess.
  runCore(() => {
    const agentsDir = path.join(agent, 'agents');
    if (!exists(agentsDir)) {
      add('FAIL', 'role files', 'no agents directory at ' + agentsDir);
      return;
    }
    const names = fs.readdirSync(agentsDir).filter((name) => name.endsWith('.md'));
    if (names.length === 0) {
      add('FAIL', 'role files', 'agents/ holds no *.md role files');
      return;
    }
    const problems = [];
    const notes = [];
    for (const name of names) {
      const rel = 'agents/' + name;
      const text = read(path.join(agentsDir, name)) || '';
      const body = frontmatter(text);
      if (!body) {
        problems.push(rel + ': no frontmatter');
        continue;
      }
      // What the loader sees, not what the first line of the file says. pi-subagents keeps the
      // LAST duplicate key, so a role that reads `name: review` and then `name: ""` is
      // `name: ""` to `loadAgentsFromDefinitionFiles` and gets skipped (agents.js:1915).
      // fmField() returns the first match, which is exactly the line the loader ignores.
      const parsedRole = subagentsFrontmatter ? subagentsFrontmatter(text).frontmatter : undefined;
      const declared = fmField(body, 'name');
      const loaderName = parsedRole && typeof parsedRole.name === 'string' ? parsedRole.name : undefined;
      const effectiveName = loaderName !== undefined ? loaderName : (declared ? declared[0] : undefined);
      const expected = name.replace(/\.md$/, '');
      if (!effectiveName) {
        problems.push(rel + ': no name: line the loader can read (an empty one, or a second name:'
          + ' that overrides the first), and pi-subagents skips such a role (src/agents/agents.js:1915)');
      } else if (effectiveName !== expected) {
        problems.push(rel + ': name: ' + effectiveName + ' does not match the file name ' + expected);
      }
      // What the loader sees, not what the raw line looks like: `description: |` with an empty
      // block resolves to "", and `description:` followed by an indented body resolves to that
      // body. Quoted values are unquoted by the parser too, so `description: ""` is "" here.
      // A missing package means the question cannot be answered the loader's way; saying so is
      // honest, and a missing pi-subagents is already a FAIL in `packages installed`.
      if (!parsedRole) {
        notes.push(rel + ': description not verifiable, pi-subagents is not installed under npm/node_modules');
        continue;
      }
      const description = parsedRole.description;
      const value = typeof description === 'string' ? description : '';
      if (value === '') {
        problems.push(rel + ': no description: line, or one the loader reads as empty'
          + ', and pi-subagents skips a role that has none (src/agents/agents.js:1915)');
      } else if (value.trim() === '') {
        // The loader accepts it (any truthy string), so this is not a load failure - but a
        // description made of spaces labels nothing. WARN, not FAIL: same rule the loader uses.
        notes.push(rel + ': description: is whitespace only; the role loads but names nothing');
      }
    }
    if (problems.length > 0) add('FAIL', 'role files', problems.join('; '));
    else if (notes.length > 0) {
      add('WARN', 'role files', notes.join('; ') + '; every name: matches its file name');
    } else {
      add('PASS', 'role files', names.length
        + ' role file(s), every name: matches its file name and every description: is set');
    }
  });

  // 12. Magic Context: pinned thresholds in every config copy that exists.
  runMemory(() => {
    const candidates = mcConfigCopies();
    const present = candidates.filter(exists);
    if (present.length === 0) {
      add('FAIL', 'magic context thresholds', 'no magic-context.jsonc in ' + candidates.join(' or '));
      return;
    }
    const problems = [];
    for (const file of present) {
      const parsed = tryParse(file);
      if (!parsed.value) {
        problems.push(file + ': ' + parsed.error);
        continue;
      }
      for (const [label, get, expected] of PINNED_MC) {
        const actual = get(parsed.value);
        if (actual !== expected) {
          problems.push(path.basename(file) + ' ' + label + ' = ' + actual + ' (expected ' + expected + ') in ' + file);
        }
      }
    }
    if (problems.length > 0) add('FAIL', 'magic context thresholds', problems.join('; '));
    else {
      add('PASS', 'magic context thresholds',
        present.length + ' config copy(ies), ' + PINNED_MC.length + ' pinned values each');
    }
  });

  // 12b. Magic Context model choices (memory module): every thinking level historian/dreamer name
  //      - primary and fallback - must exist in that model's thinkingLevelMap.
  //      `magpie/deepseek/deepseek-v4-pro` maps medium to null, so a `medium` fallback would run at
  //      the provider default while the config read as if the level were in effect. WARN and not
  //      FAIL: the primary still runs with a valid level, and a fallback only matters when the
  //      primary fails. The valid levels are printed so the fix is not a guess.
  runMemory(() => {
    const candidates = mcConfigCopies();
    const present = candidates.filter(exists);
    if (present.length === 0) {
      add('FAIL', 'magic context model thinking', 'no magic-context.jsonc in ' + candidates.join(' or '));
      return;
    }
    const registry = tryParse(path.join(agent, 'models.json')).value || { providers: {} };
    const problems = [];
    const unsupported = [];
    const notes = [];
    const checked = new Set();
    for (const file of present) {
      const parsed = tryParse(file);
      if (!parsed.value) {
        problems.push(file + ': ' + parsed.error);
        continue;
      }
      for (const role of MC_MODEL_ROLES) {
        const roleConfig = parsed.value[role];
        const pi = roleConfig && typeof roleConfig === 'object' ? roleConfig.pi : undefined;
        if (!pi || typeof pi !== 'object') {
          notes.push(path.basename(file) + ' has no ' + role + '.pi block');
          continue;
        }
        const entries = [{ where: role + '.pi', model: pi.model, level: pi.thinking_level }];
        const fallbacks = Array.isArray(pi.fallback_models) ? pi.fallback_models : [];
        for (let i = 0; i < fallbacks.length; i += 1) {
          const entry = fallbacks[i];
          const object = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
          entries.push({ where: role + '.pi.fallback_models[' + i + ']', model: object.model, level: object.thinking_level });
        }
        for (const entry of entries) {
          if (typeof entry.model !== 'string' || entry.model.trim() === '') {
            problems.push(path.basename(file) + ' ' + entry.where + ' names no model');
            continue;
          }
          const modelId = entry.model.trim();
          const level = typeof entry.level === 'string' ? entry.level.trim() : '';
          const resolved = resolveModel(registry, modelId);
          if (resolved.error) {
            unsupported.push(entry.where + ' model ' + modelId + ' cannot be checked: ' + resolved.error);
            continue;
          }
          if (level === '') {
            notes.push(entry.where + ' (' + modelId + ') names no thinking_level, so the provider default applies');
            continue;
          }
          if (!THINKING_LEVELS.includes(level)) {
            unsupported.push(entry.where + ' thinking ' + JSON.stringify(level) + ' is not a level name (expected '
              + THINKING_LEVELS.join('/') + ')');
            continue;
          }
          const map = resolved.model.thinkingLevelMap;
          if (!map || typeof map !== 'object' || Object.keys(map).length === 0) {
            notes.push(entry.where + ' (' + modelId + '): registry has no level map, level passed through');
            continue;
          }
          const supported = THINKING_LEVELS.filter((name) => name in map && map[name] !== null);
          if (!(level in map) || map[level] === null) {
            unsupported.push(entry.where + ': thinking ' + level + ' has no effect on ' + modelId
              + ' (null in its thinkingLevelMap); supported: ' + (supported.join('/') || 'none'));
            continue;
          }
          checked.add(role + ' <- ' + modelId + ' / ' + level);
        }
      }
    }
    if (problems.length > 0) add('FAIL', 'magic context model thinking', problems.join('; '));
    else if (unsupported.length > 0) add('WARN', 'magic context model thinking', unsupported.join('; '));
    else add('PASS', 'magic context model thinking', [...checked].join(', '));
    if (notes.length > 0) add('PASS', 'magic context model thinking passthrough', notes.join('; '));
  });

  // 13. Vendor packages (memory module): vendor/node_modules is installed from
  //     vendor/package.json, so a declared dependency that is not on disk is a loader that
  //     fails at startup (Magic Context is the one this deployment pins). The installed
  //     version is cross-checked against BOTH the declared range and package-lock.json:
  //     a hand-edited package.json (0.49.12 -> 0.48.0) used to pass because nothing read the
  //     version at all, and a broken manifest was only a WARN.
  runMemory(() => {
    const manifestFile = path.join(agent, 'vendor', 'package.json');
    const manifest = tryParseStrict(manifestFile);
    if (!manifest.value) {
      add('FAIL', 'vendor packages', 'vendor/package.json is unusable: ' + (manifest.error || 'unparsable')
        + ' at ' + manifestFile);
      return;
    }
    const declared = manifest.value.dependencies;
    if (!declared || typeof declared !== 'object' || Object.keys(declared).length === 0) {
      add('FAIL', 'vendor packages', 'vendor/package.json declares no dependencies;'
        + ' vendor/node_modules cannot be reproduced from it');
      return;
    }
    const lockFile = path.join(agent, 'vendor', 'package-lock.json');
    const lock = tryParseStrict(lockFile);
    const semver = loadSemver(agent);
    const problems = [];
    const unverified = [];
    const versions = [];
    for (const name of Object.keys(declared)) {
      const range = String(declared[name]);
      const pkg = tryParse(path.join(agent, 'vendor', 'node_modules', name, 'package.json'));
      if (!pkg.value) {
        problems.push(name + ' is declared but not installed (' + range + ')');
        continue;
      }
      const installed = String(pkg.value.version || '');
      versions.push(name + '@' + (installed || 'no version field'));
      const syntax = rangeSyntaxProblem(range, semver);
      if (syntax !== '') {
        problems.push(name + ': declared range ' + JSON.stringify(range) + ' ' + syntax);
        continue;
      }
      const fit = satisfiesRange(installed, range, semver);
      if (fit.checked && !fit.ok) {
        problems.push(name + ': installed ' + (installed || '(none)') + ' does not satisfy declared '
          + range + ' (' + fit.why + ')');
      } else if (!fit.checked) {
        unverified.push(name + '@' + installed + ' vs ' + range);
      }
      if (!lock.value) {
        problems.push('vendor/package-lock.json is unusable (' + (lock.error || 'unparsable')
          + '), so the installed version cannot be cross-checked');
        continue;
      }
      const entry = lock.value.packages && lock.value.packages['node_modules/' + name];
      const locked = entry && entry.version;
      if (locked === undefined) problems.push(name + ' has no entry in vendor/package-lock.json');
      else if (String(locked) !== installed) {
        problems.push(name + ': installed ' + (installed || '(none)') + ' but vendor/package-lock.json records ' + locked);
      }
    }
    if (problems.length > 0) add('FAIL', 'vendor packages', problems.join('; '));
    else {
      add('PASS', 'vendor packages', versions.join(', ') + ' (declared range and lock file agree'
        + (unverified.length > 0 ? '; comparison not supported for ' + unverified.join(', ') : '')
        + ')' + (semver ? '' : '; semver package absent, syntax checked against the four supported forms'));
    }
  });

  // 14. Resident memory canary (memory module): the extension injects RESIDENT.md every
  //     turn, so this reports which of the three states it is in - disabled, empty, or a
  //     real payload (possibly truncated by the budget) - using the extension's own
  //     cleaning/truncation code instead of a second implementation that could drift.
  //     Only counts and the path are reported; the memory body never reaches this output.
  await runMemoryAsync(async () => {
    // extensions/resident-memory/core.ts, not the extensions top level: Pi auto-discovers
    // extensions/*.ts and would fail to load a helper module there (no factory function).
    const coreFile = path.join(agent, 'extensions', 'resident-memory', 'core.ts');
    let core;
    try {
      core = await import(pathToFileURL(coreFile).href);
    } catch (error) {
      add('FAIL', 'resident memory canary', 'cannot load ' + coreFile + ': '
        + (error && error.message ? error.message : String(error)));
      return;
    }
    if (core.isDisabled()) {
      add('PASS', 'resident memory canary', 'disabled (PI_RESIDENT_MEMORY_OFF=1); the section is removed every turn');
      return;
    }
    let budget;
    try {
      budget = core.budgetFromEnv();
    } catch (error) {
      add('FAIL', 'resident memory canary', error && error.message ? error.message : String(error));
      return;
    }
    const file = core.memoryPath(agent);
    let raw;
    try {
      raw = await core.readMemoryFile(file);
    } catch (error) {
      add('FAIL', 'resident memory canary', error && error.message ? error.message : String(error));
      return;
    }
    if (raw === undefined) {
      add('PASS', 'resident memory canary', 'no file at ' + file + '; nothing is injected');
      return;
    }
    const cleaned = core.cleanContent(raw);
    if (cleaned === '') {
      const chars = core.charCount(raw);
      add('WARN', 'resident memory canary', chars === 0
        ? file + ' is empty; nothing is injected'
        : file + ' has ' + chars + ' chars but nothing survives cleaning (comments/frontmatter only); nothing is injected');
      return;
    }
    const built = core.buildSection(cleaned, budget);
    const cleanedChars = core.charCount(cleaned);
    if (!built.injectable) {
      // A budget that cannot hold even the frame (or one line) is a misconfiguration, not a
      // quiet default: the documented behaviour is "inject the file", and this injects nothing.
      add('FAIL', 'resident memory canary', 'budget ' + budget + ' injects nothing (' + built.reason
        + '; frame is ' + core.FRAME_LENGTH + ' code points, body budget ' + built.memoryBudget
        + '); raise ' + core.BUDGET_ENV + ' or lower the file');
    } else if (built.truncated) {
      add('PASS', 'resident memory canary', cleanedChars + ' chars cleaned, injected '
        + core.charCount(built.text) + ' of ' + built.memoryBudget + ' body budget, '
        + built.omittedLines + ' line(s) omitted');
    } else {
      add('PASS', 'resident memory canary', cleanedChars + ' chars cleaned, injected whole (body budget '
        + built.memoryBudget + ')');
    }
  });

  // 15. Magic Context embedding (memory module). The vectors come from a local unit serving
  //     an OpenAI-compatible endpoint; a wrong endpoint or model degrades memory search to
  //     keyword-only without any error, so the block is validated in every config copy.
  runMemory(() => {
    const copies = mcConfigCopies();
    const present = copies.filter(exists);
    if (present.length === 0) {
      add('FAIL', 'magic context embedding', 'no magic-context.jsonc in ' + copies.join(' or '));
      return;
    }
    const problems = [];
    const notes = [];
    for (const file of present) {
      const parsed = tryParse(file);
      if (!parsed.value) {
        problems.push(file + ': ' + parsed.error);
        continue;
      }
      const embedding = parsed.value.embedding;
      if (!embedding || typeof embedding !== 'object') {
        problems.push(path.basename(file) + ' has no embedding block');
        continue;
      }
      for (const key of ['provider', 'endpoint', 'model']) {
        if (typeof embedding[key] !== 'string' || embedding[key].trim() === '') {
          problems.push(path.basename(file) + ' embedding.' + key + ' is missing');
        }
      }
      if (typeof embedding.endpoint === 'string' && !isLoopbackUrl(embedding.endpoint)) {
        // Redacted: the endpoint may carry userinfo (user:password@host) and this output is
        // printed and JSON-serialised, so the URL must never be echoed back verbatim.
        problems.push(path.basename(file) + ' embedding.endpoint is not a loopback http(s) URL'
          + ' (scheme ' + safeScheme(embedding.endpoint) + '): ' + redactUrl(embedding.endpoint));
      }
      const maxTokens = embedding.max_input_tokens;
      if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || maxTokens <= 0)) {
        problems.push(path.basename(file) + ' embedding.max_input_tokens must be a positive integer');
      }
      if (!problems.some((problem) => problem.startsWith(path.basename(file)))) {
        notes.push(embedding.model + ' @ ' + redactUrl(embedding.endpoint));
      }
    }
    if (problems.length > 0) add('FAIL', 'magic context embedding', problems.join('; '));
    else add('PASS', 'magic context embedding', [...new Set(notes)].join(', '));
  });

  // 16. Local embedding unit (memory module): a config that names the right endpoint still
  //     degrades to keyword-only search when nothing is listening or the model answers with a
  //     different dimension. One real request proves the unit is up.
  //     Hard rules (they used to be "any non-empty array is fine"):
  //       - a non-loopback endpoint is a FAIL *before* any request is sent: this script must not
  //         ship an embedding prompt off the machine because a config was edited;
  //       - the vector length must equal the model's published dimension (384 here), and every
  //         entry must be a number, so a 1-element stub or 384 strings cannot pass;
  //       - a missing vector is a FAIL, not a WARN.
  //     A stopped unit stays a WARN: it is often just not running and Pi keeps working.
  //     Only the redacted URL, the model name and the vector length are reported.
  await runMemoryAsync(async () => {
    const override = process.env.PI_DOCTOR_EMBEDDING_URL;
    let endpoint = 'http://127.0.0.1:19384/v1';
    let model = 'multilingual-e5-small';
    for (const file of mcConfigCopies()) {
      const embedding = (tryParse(file).value || {}).embedding;
      if (embedding && typeof embedding.endpoint === 'string' && embedding.endpoint !== '') {
        endpoint = embedding.endpoint;
        if (typeof embedding.model === 'string' && embedding.model !== '') model = embedding.model;
        break;
      }
    }
    const url = override || endpoint.replace(/\/+$/, '') + '/embeddings';
    const shown = redactUrl(url);
    if (!isLoopbackUrl(url)) {
      add('FAIL', 'local embedding', 'refusing to probe a non-loopback endpoint ' + shown
        + ' (only 127.0.0.0/8, ::1 and localhost are allowed; no request was sent)');
      return;
    }
    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, input: 'pi-doctor probe' }),
        // Redirects are NOT followed: fetch() follows them by default, so a loopback endpoint
        // answering 307 to a remote host would re-POST the probe body (and the prompt) there.
        // 'manual' hands the 3xx back and the check fails instead.
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      const reason = redactUrlText(String(error && error.message ? error.message : error).split('\n')[0], url, shown);
      add('WARN', 'local embedding', 'no answer from ' + shown + ' (' + reason + ')'
        + '; the embedding unit may simply not be running');
      return;
    }
    if (response.status >= 300 && response.status < 400) {
      // Only the status and the redacted Location are reported: the probe must never be
      // re-sent anywhere, not even to another loopback port, because the caller cannot tell
      // where the body ends up.
      const location = response.headers.get('location');
      let target = '';
      if (location) {
        try {
          target = ' redirecting to ' + redactUrl(new URL(location, url).toString());
        } catch {
          target = ' redirecting to an unparsable location';
        }
      }
      add('FAIL', 'local embedding', shown + ' answered HTTP ' + response.status + target
        + '; the probe is not followed (a redirect could re-send the prompt off the machine)');
      return;
    }
    if (!response.ok) {
      add('WARN', 'local embedding', shown + ' answered HTTP ' + response.status
        + '; the unit is up but not ready (wrong model name or still loading)');
      return;
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
    const vector = payload && payload.data && payload.data[0] && payload.data[0].embedding;
    const expected = expectedEmbeddingDimension(model);
    if (!Array.isArray(vector) || vector.length === 0) {
      add('FAIL', 'local embedding', shown + ' answered without an embedding array'
        + '; memory search would silently fall back to keywords');
      return;
    }
    const nonNumbers = vector.filter((value) => typeof value !== 'number' || !Number.isFinite(value));
    if (nonNumbers.length > 0) {
      add('FAIL', 'local embedding', shown + ' returned ' + vector.length + ' entries but '
        + nonNumbers.length + ' are not finite numbers (first offender is a '
        + typeof nonNumbers[0] + '); Magic Context needs a numeric vector');
      return;
    }
    if (expected === undefined) {
      add('WARN', 'local embedding', model + ' @ ' + shown + ' dimension=' + vector.length
        + '; this model has no known dimension in the doctor, so it cannot be verified');
      return;
    }
    if (vector.length !== expected) {
      add('FAIL', 'local embedding', model + ' @ ' + shown + ' dimension=' + vector.length
        + ' but the model publishes ' + expected + '; the vectors would not match the stored index');
      return;
    }
    add('PASS', 'local embedding', model + ' @ ' + shown + ' dimension=' + vector.length + ' (as published)');
  });

  // 17. Magpie route (magpie module): models.json providers.magpie is where the judge and most
  //     agent roles resolve, so a missing block or a non-loopback URL breaks them all at once.
  runMagpie(() => {
    const registry = tryParse(path.join(agent, 'models.json'));
    if (!registry.value) {
      add('FAIL', 'magpie provider', registry.error + ' at ' + path.join(agent, 'models.json'));
      return;
    }
    const provider = (registry.value.providers || {}).magpie;
    if (!provider) {
      add('FAIL', 'magpie provider', 'models.json has no providers.magpie entry');
      return;
    }
    const problems = [];
    if (!isLoopbackUrl(provider.baseUrl)) {
      problems.push('providers.magpie.baseUrl is not a loopback http(s) URL (scheme '
        + safeScheme(provider.baseUrl) + '): ' + redactUrl(provider.baseUrl));
    }
    const models = Array.isArray(provider.models) ? provider.models.length : 0;
    if (models === 0) problems.push('providers.magpie declares no models');
    if (problems.length > 0) add('FAIL', 'magpie provider', problems.join('; '));
    else add('PASS', 'magpie provider', redactUrl(provider.baseUrl) + ', ' + models + ' model(s)');
  });

  // 18. Web search routing: pi-web-access validates web-search.json while loading its config
  //     and throws on an unknown value, so a bad entry breaks web_search for that process.
  //     The allowed values come from the installed package's own source, not a guess.
  //
  //     Two hard rules proven from the installed source (pi-web-access@0.44.0,
  //     gemini-search.ts:157-208, `getSearchConfig` / `normalizeSearchRouting`):
  //       - the file is read with plain `JSON.parse` and must have an object root;
  //       - `searchRouting` is normalised and validated on EVERY load. `searchProvider` and
  //         `searchRouting.useCurrentModel` only affect which routing is *used*
  //         (`getConfiguredSearchRouting`, gemini-search.ts:215) - they never skip validation,
  //         so an illegal fallbackOn or an unknown provider is a load failure either way.
  //         There is no "inert because searchProvider is set" bypass: that claim was wrong.
  runCore(() => {
    const configFile = path.join(agent, 'web-search.json');
    const parsed = tryParseStrict(configFile);
    if (!parsed.value) {
      // Pi parses this file while loading pi-web-access: an unparsable one takes web_search
      // down at load time, so it is a FAIL rather than a style note.
      add('FAIL', 'web-search.json', (parsed.error || 'unparsable') + ' at ' + configFile);
      return;
    }
    const config = parsed.value;
    if (config.searchRouting === undefined) {
      add('PASS', 'web-search routing', 'no searchRouting block; pi-web-access defaults apply');
      return;
    }
    if (!config.searchRouting || typeof config.searchRouting !== 'object' || Array.isArray(config.searchRouting)) {
      add('FAIL', 'web-search routing', 'searchRouting must be an object (pi-web-access throws on load:'
        + ' "searchRouting in <path> must be an object")');
      return;
    }
    const packageRoot = path.join(agent, 'npm', 'node_modules', 'pi-web-access');
    const pkg = tryParse(path.join(packageRoot, 'package.json'));
    if (!pkg.value) {
      add('WARN', 'web-search routing', 'pi-web-access not installed under npm/node_modules; cannot verify routing values');
      return;
    }
    const sources = ['gemini-search.ts', 'dist/gemini-search.js', 'dist/index.js']
      .map((rel) => path.join(packageRoot, rel))
      .map((file) => read(file))
      .filter((text) => text !== undefined);
    const extract = (name) => {
      for (const text of sources) {
        const match = new RegExp(name + '\\s*=\\s*\\[([^\\]]*)\\]').exec(text);
        if (match) {
          return [...match[1].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
        }
      }
      return undefined;
    };
    const kinds = extract('VALID_ROUTING_KINDS');
    const providers = extract('RESOLVED_SEARCH_PROVIDERS');
    const version = pkg.value.version;
    const context = typeof config.searchProvider === 'string' && config.searchProvider !== ''
      ? ' (searchProvider=' + config.searchProvider + ' does not skip this validation)'
      : '';

    const useCurrentModel = config.searchRouting.useCurrentModel;
    if (useCurrentModel !== undefined && typeof useCurrentModel !== 'boolean') {
      add('FAIL', 'web-search useCurrentModel',
        'must be a boolean (pi-web-access ' + version + ' throws on load: "searchRouting.useCurrentModel ...'
        + ' must be a boolean")' + context);
    } else if (useCurrentModel === undefined) {
      add('PASS', 'web-search useCurrentModel', 'unset; it only affects provider eligibility, never validation');
    } else {
      add('PASS', 'web-search useCurrentModel', String(useCurrentModel));
    }

    const fallbackOn = config.searchRouting.fallbackOn;
    if (!Array.isArray(fallbackOn) || fallbackOn.length === 0) {
      add('FAIL', 'web-search fallbackOn',
        'must be a non-empty array (pi-web-access throws on load otherwise)' + context);
    } else if (!kinds) {
      add('WARN', 'web-search fallbackOn', 'cannot read VALID_ROUTING_KINDS from pi-web-access ' + version + ' source');
    } else {
      const unknown = fallbackOn.filter((kind) => !kinds.includes(kind));
      if (unknown.length > 0) {
        add('FAIL', 'web-search fallbackOn', 'unsupported: ' + unknown.join(', ') + ' (pi-web-access ' + version
          + ' only accepts ' + kinds.join(', ') + ')' + context);
      } else {
        add('PASS', 'web-search fallbackOn', fallbackOn.join(', ') + ' (all valid in ' + version + ')');
      }
    }

    // Providers follow the installed `normalizeResolvedProviderList` (gemini-search.ts:225-241),
    // which walks the array once and, per entry: (1) treats a non-string as "" and rejects it
    // as an invalid provider, (2) `trim().toLowerCase()`s it and rejects an unknown name,
    // (3) rejects a repeat of an entry already accepted. So the type check comes FIRST and
    // duplicate detection runs on the normalised value: `["exa", " ExA "]` is a duplicate
    // (old code compared the raw strings, and `[["exa"]]` even passed because
    // `String(["exa"]) === "exa"`).
    const routed = config.searchRouting.providers;
    if (!Array.isArray(routed) || routed.length === 0) {
      add('FAIL', 'web-search providers', 'must be a non-empty array' + context);
      return;
    }
    if (!providers) {
      add('WARN', 'web-search providers', 'cannot read RESOLVED_SEARCH_PROVIDERS from pi-web-access ' + version + ' source');
      return;
    }
    const seen = [];
    let providerProblem = '';
    for (let index = 0; index < routed.length && providerProblem === ''; index += 1) {
      const entry = routed[index];
      if (typeof entry !== 'string') {
        providerProblem = 'providers[' + index + '] is not a string (' + typeof entry + ': '
          + JSON.stringify(entry) + '); pi-web-access ' + version + ' normalises it to "" and rejects it'
          + ' as an invalid provider' + context;
      } else if (entry.trim() === '') {
        providerProblem = 'providers[' + index + '] is an empty string; pi-web-access ' + version
          + ' rejects it as an invalid provider' + context;
      } else if (!providers.includes(entry.trim().toLowerCase())) {
        providerProblem = 'not in the ' + version + ' provider list: ' + entry.trim().toLowerCase()
          + ' (known: ' + providers.join(', ') + ')' + context;
      } else if (seen.includes(entry.trim().toLowerCase())) {
        // 0.44.0 throws `must not contain duplicates: <normalised>`; the check is on the value
        // after trim+lowercase, so "exa" and " ExA " are the same provider.
        providerProblem = 'duplicates rejected by pi-web-access ' + version
          + ' (compared after trim+lowercase): ' + entry.trim().toLowerCase()
          + ' appears at index ' + seen.indexOf(entry.trim().toLowerCase()) + ' and ' + index + context;
      } else {
        seen.push(entry.trim().toLowerCase());
      }
    }
    if (providerProblem !== '') {
      add('FAIL', 'web-search providers', providerProblem);
    } else {
      add('PASS', 'web-search providers', seen.join(' -> ') + ' (all known to ' + version + ')');
    }
  });

  // 19. Subagent runtime config: pi-subagents fails to load the config on an invalid
  //     numeric value, so validate the keys this deployment actually sets.
  runCore(() => {
    const file = path.join(agent, 'extensions/subagent/config.json');
    const parsed = tryParse(file);
    if (!parsed.value) {
      add('FAIL', 'subagent config', parsed.error + ' at ' + file);
      return;
    }
    const problems = [];
    const positive = (key, max) => {
      const value = parsed.value[key];
      if (value === undefined) return;
      if (!Number.isInteger(value) || value <= 0) problems.push(key + ' must be a positive integer');
      else if (max !== undefined && value > max) problems.push(key + ' exceeds ' + max);
    };
    positive('globalConcurrencyLimit');
    positive('maxActiveAsyncRunsPerSession');
    positive('checkpointBeforeDeadlineMs', 2147483647);
    positive('timeoutMs', 2147483647);
    positive('toolTimeoutMs', 2147483647);
    const activation = parsed.value.toolActivation;
    if (activation !== undefined && !['auto', 'dynamic', 'eager'].includes(activation)) {
      problems.push('toolActivation must be auto, dynamic or eager');
    }
    if (problems.length > 0) add('FAIL', 'subagent config', problems.join('; '));
    else {
      add('PASS', 'subagent config', Object.entries(parsed.value).map(([key, value]) => key + '=' + value).join(' '));
    }
  });

  // 20. Credentials: only the reference shape is inspected, never a value.
  runCore(() => {
    const problems = [];
    let references = 0;
    let local = 0;
    const walk = (value, prefix) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        if (/apikey$/i.test(key) && typeof child === 'string' && child !== '') {
          if (/^\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\})$/.test(child)) {
            references += 1;
            const name = child.replace(/^\$\{?/, '').replace(/\}$/, '');
            if (!process.env[name]) problems.push(prefix + '.' + key + ' references $' + name + ', which is unset');
          } else {
            const base = typeof value.baseUrl === 'string' ? value.baseUrl : '';
            // Loopback is decided by parsing the URL host, not by prefix matching the string:
            // http://localhost.example.invalid/ is a remote host that only *starts* with
            // "localhost", so a literal key stored there is a real leak.
            // The value's LENGTH is never a signal: a four-character key is still a secret,
            // and the old `child.length <= 8` shortcut let exactly that shape through.
            if (isLoopbackUrl(base)) {
              local += 1;
            } else {
              const host = safeHost(base);
              problems.push(prefix + '.' + key + ' is a literal secret for non-loopback host '
                + host + ' (length ' + child.length + ' is not a signal: any literal is a leak);'
                + ' use a $VAR reference');
            }
          }
        }
        walk(child, prefix + '.' + key);
      }
    };
    for (const file of ['models.json', 'web-search.json', 'settings.json']) {
      const parsed = tryParse(path.join(agent, file));
      if (parsed.value) walk(parsed.value, file);
    }
    if (problems.length > 0) add('FAIL', 'credential references', problems.join('; '));
    else {
      add('PASS', 'credential references',
        references + ' $VAR reference(s) set, ' + local + ' loopback placeholder(s), no literal secret');
    }
  });

  // 21. codemode.mode: AGENTS.md and APPEND_SYSTEM.md describe the "only" contract.
  runCore(() => {
    const codemode = settings.codemode || {};
    if (codemode.mode === 'only') add('PASS', 'codemode', 'mode=only inlineBudget=' + codemode.inlineBudget);
    else {
      add('WARN', 'codemode',
        'mode=' + (codemode.mode || 'unset (default on)') + '; the documented tool contract assumes "only"');
    }
  });

  // 22. Optional: rtk. Missing is not a fault, it only disables command compaction.
  runCore(() => {
    try {
      const version = execFileSync('rtk', ['--version'], {
        encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      add('PASS', 'rtk availability', version);
    } catch {
      add('WARN', 'rtk availability', 'not on PATH (optional)');
    }
  });

  // 23. Optional: mcp.json. Only present when an MCP server is configured on purpose.
  runCore(() => {
    const file = path.join(agent, 'mcp.json');
    if (!exists(file)) {
      add('WARN', 'mcp.json', 'absent; no MCP servers configured (optional)');
      return;
    }
    const parsed = tryParse(file);
    if (!parsed.value) {
      add('FAIL', 'mcp.json', parsed.error);
      return;
    }
    const servers = Object.keys(parsed.value.mcpServers || {});
    add('PASS', 'mcp.json', servers.length + ' server(s): ' + (servers.join(', ') || 'none'));
  });

  // Output
  const counts = { PASS: 0, WARN: 0, FAIL: 0 };
  for (const result of results) counts[result.status] += 1;
  if (opts.json) {
    console.log(JSON.stringify({
      home,
      agentDir: agent,
      modules: opts.modules,
      platform: process.platform,
      arch: process.arch,
      counts,
      results,
    }, null, 2));
  } else {
    console.log('pi-doctor  home ' + home);
    console.log('           agent dir ' + agent);
    console.log('           modules ' + opts.modules.join(', '));
    console.log('');
    const width = Math.max(...results.map((result) => result.label.length));
    for (const result of results) {
      console.log(result.status + '  ' + result.label.padEnd(width)
        + (result.detail ? '  ' + result.detail : ''));
    }
    console.log('');
    console.log(counts.PASS + ' PASS / ' + counts.WARN + ' WARN / ' + counts.FAIL + ' FAIL');
    if (counts.FAIL > 0) {
      console.log('');
      console.log('FAIL means this deployment does not match AGENTS.md and docs/pi-upgrade.md.');
      console.log('Fix those before trusting the configuration.');
    }
  }
  if (counts.FAIL > 0) process.exit(1);
}

await main();
