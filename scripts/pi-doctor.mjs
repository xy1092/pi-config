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
// That is also why this script never calls `pi list` - on Pi 1.5.2 that command
// installs packages declared in settings.json but absent on disk, so it is a
// write operation disguised as a listing. Package state is read from
// npm/node_modules/<pkg>/package.json instead.
//
// Exit codes: 0 = no FAIL, 1 = at least one FAIL, 2 = bad usage.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  'extensions/pi-approval/config.json',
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

// The deployment pins these five Magic Context values on purpose (AGENTS.md
// documents the budgets). Drift here silently changes injection and compaction.
const PINNED_MC = [
  ['memory.injection_budget_tokens', (c) => c.memory && c.memory.injection_budget_tokens, 16000],
  ['execute_threshold_percentage', (c) => c.execute_threshold_percentage, 60],
  ['protected_tokens', (c) => c.protected_tokens, 96000],
  ['history_budget_percentage', (c) => c.history_budget_percentage, 0.25],
  ['historian_timeout_ms', (c) => c.historian_timeout_ms, 600000],
];

// APPEND_SYSTEM.md is injected on every turn, so it has a hard character budget
// (roughly 200 tokens). Keep it to the few contract lines that prevent real mistakes.
const APPEND_SYSTEM_BUDGET = 800;

const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// Tool names this deployment can plausibly declare in an agent's `tools:` list.
// Unknown names are a WARN, not a FAIL: a new package may add tools at any time.
const KNOWN_TOOLS = new Set([
  'read', 'write', 'edit', 'bash', 'grep', 'find', 'ls', 'codemode', 'image', 'skill', 'todowrite',
  'ask_user', 'subagent', 'subagent_supervisor', 'contact_supervisor', 'bg_wait', 'model_candidates',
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

/** Raw text after `key:` on its line, without list splitting. */
function fmRaw(body, key) {
  const match = new RegExp('^' + key + ':\\s*(.*)$', 'm').exec(body);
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

// ---------------------------------------------------------------- checks

function main() {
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

  const settingsPath = path.join(agent, 'settings.json');
  const settingsParsed = tryParse(settingsPath);
  const settings = settingsParsed.value || {};

  add('PASS', 'platform', process.platform + '-' + process.arch);

  // 1. Pi binary. Read-only: --version only prints.
  guard(() => {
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
  guard(() => {
    if (settingsParsed.error) {
      add('FAIL', 'settings.json', settingsParsed.error + ' at ' + settingsPath);
      return;
    }
    add('PASS', 'settings.json', 'parsed');
  });

  // 3. Declared packages resolve on disk, with the declared version
  guard(() => {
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

  // 4. Default model and thinking level resolve in the registry
  guard(() => {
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
  guard(() => {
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
  guard(() => {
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
  guard(() => {
    const agentsDir = path.join(agent, 'agents');
    if (!exists(agentsDir)) {
      add('FAIL', 'subagent roles', 'no agents directory at ' + agentsDir);
      return;
    }
    const registry = tryParse(path.join(agent, 'models.json')).value || { providers: {} };
    const names = fs.readdirSync(agentsDir).filter((name) => name.endsWith('.md'));
    const problems = [];
    const notes = [];
    const levels = [];
    const unknownTools = new Set();
    for (const name of names) {
      const text = read(path.join(agentsDir, name)) || '';
      const body = frontmatter(text);
      const rel = 'agents/' + name;
      if (!body) {
        problems.push(rel + ': no frontmatter');
        continue;
      }
      const model = fmField(body, 'model');
      if (!model || model.length === 0) {
        problems.push(rel + ': no model: line (local convention requires one)');
      } else {
        const resolved = resolveModel(registry, model[0]);
        if (resolved.error) {
          problems.push(rel + ': ' + resolved.error);
        } else {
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

      // toolBudget must be inline JSON: a malformed one makes the agent file fail to load.
      const budget = fmRaw(body, 'toolBudget');
      if (budget) {
        let parsedBudget;
        try {
          parsedBudget = JSON.parse(budget);
        } catch {
          problems.push(rel + ': toolBudget is not inline JSON (' + budget + ')');
        }
        if (parsedBudget) {
          const hard = parsedBudget.hard;
          const soft = parsedBudget.soft;
          if (!Number.isInteger(hard) || hard <= 0) problems.push(rel + ': toolBudget.hard must be a positive integer');
          if (soft !== undefined && (!Number.isInteger(soft) || soft <= 0 || soft > hard)) {
            problems.push(rel + ': toolBudget.soft must be a positive integer no greater than hard');
          }
          const block = parsedBudget.block;
          const blockOk = block === undefined || block === '*'
            || (Array.isArray(block) && block.length > 0 && block.every((item) => typeof item === 'string'));
          if (!blockOk) problems.push(rel + ': toolBudget.block must be a non-empty string array or "*"');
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
    else add('PASS', 'subagent roles', names.length + ' role(s): every model resolves in models.json');
    if (levels.length > 0) add('WARN', 'agent thinking level drift', levels.join('; '));
    if (unknownTools.size > 0) {
      add('WARN', 'agent tools unknown', [...unknownTools].join(', ') + ' (extend KNOWN_TOOLS if a package added them)');
    }
    if (notes.length > 0) add('PASS', 'thinking passthrough', notes.join('; '));
  });

  // 8. Approval judge config vs what AGENTS.md documents.
  //    This pair had already drifted once: deepseek-v4-flash vs magpie/auto/deepseek-v4.1-flash.
  guard(() => {
    const configFile = path.join(agent, 'extensions/pi-approval/config.json');
    const parsed = tryParse(configFile);
    const agentsText = read(path.join(agent, 'AGENTS.md'));
    if (!parsed.value || agentsText === undefined) {
      add('WARN', 'judge config vs AGENTS.md', 'approval config or AGENTS.md missing');
      return;
    }
    const judge = parsed.value.judge || {};
    const problems = [];
    if (!parsed.value.enabled) problems.push('pi-approval is disabled but AGENTS.md describes smart mode');
    if (!judge.enabled) problems.push('judge.enabled is not true');
    if (!judge.provider || !judge.model) {
      problems.push('judge.provider/judge.model missing');
    } else if (agentsText.indexOf(judge.provider + '/' + judge.model) < 0) {
      problems.push('AGENTS.md does not name the judge as ' + judge.provider + '/' + judge.model);
    }
    const documented = new Map();
    for (const line of agentsText.split('\n')) {
      const match = /^\s*[-*]\s*`judge\.([A-Za-z]+)`\s*:\s*`([^`]+)`/.exec(line);
      if (match) documented.set(match[1], match[2]);
    }
    for (const key of ['provider', 'model', 'reasoning', 'headless']) {
      if (judge[key] === undefined) continue;
      const actual = String(judge[key]);
      if (!documented.has(key)) problems.push('AGENTS.md has no `judge.' + key + '` bullet');
      else if (documented.get(key) !== actual) {
        problems.push('judge.' + key + ' is ' + actual + ' but AGENTS.md says ' + documented.get(key));
      }
    }
    if (problems.length === 0) {
      add('PASS', 'judge config vs AGENTS.md',
        judge.provider + '/' + judge.model + ' reasoning=' + judge.reasoning + ' headless=' + judge.headless);
    } else {
      add('FAIL', 'judge config vs AGENTS.md', problems.join('; '));
    }
  });

  // 9. APPEND_SYSTEM.md is injected every turn: it has a hard character budget.
  guard(() => {
    const file = path.join(agent, 'APPEND_SYSTEM.md');
    const text = read(file);
    if (text === undefined) {
      add('FAIL', 'APPEND_SYSTEM.md budget', 'missing at ' + file);
      return;
    }
    const chars = [...text].length;
    if (chars > APPEND_SYSTEM_BUDGET) {
      add('WARN', 'APPEND_SYSTEM.md budget', chars + ' chars > ' + APPEND_SYSTEM_BUDGET + ' budget');
    } else {
      add('PASS', 'APPEND_SYSTEM.md budget', chars + ' chars of ' + APPEND_SYSTEM_BUDGET);
    }
  });

  // 10. settings.extensions paths must exist; built-in exclusions are reported.
  guard(() => {
    const list = settings.extensions;
    if (!Array.isArray(list)) {
      add('WARN', 'extensions paths', 'settings.json has no extensions list');
      return;
    }
    const missing = [];
    const excluded = [];
    let loaded = 0;
    for (const entry of list) {
      const text = String(entry || '');
      if (text.startsWith('-')) {
        excluded.push(text.slice(1));
        continue;
      }
      loaded += 1;
      const target = text.replace(/^\+/, '').replace('{{HOME}}', home).replace('{{AGENT_DIR}}', agent);
      const resolved = path.resolve(agent, target.replace(/^~(?=\/|$)/, home));
      if (!exists(resolved)) missing.push(text);
    }
    if (missing.length > 0) add('FAIL', 'extensions paths', 'missing: ' + missing.join(', '));
    else {
      add('PASS', 'extensions paths', loaded + ' path(s) resolve'
        + (excluded.length > 0 ? '; excluded: ' + excluded.join(', ') : ''));
    }
  });

  // 11. Magic Context: pinned thresholds in every config copy that exists.
  if (enabled.has('memory')) {
    guard(() => {
      const candidates = [
        path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'cortexkit', 'magic-context.jsonc'),
        path.join(agent, 'magic-context-config', 'cortexkit', 'magic-context.jsonc'),
      ].filter((file, index, all) => all.indexOf(file) === index);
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

    guard(() => {
      const pkgFile = path.join(agent, 'vendor', 'node_modules', '@cortexkit', 'pi-magic-context', 'package.json');
      const pkg = tryParse(pkgFile);
      if (!pkg.value) add('WARN', 'magic context package', 'not found under vendor/node_modules (' + (pkg.error || 'missing') + ')');
      else add('PASS', 'magic context package', pkg.value.version + ' (vendor)');
    });

    guard(() => {
      const file = path.join(agent, 'memory', 'RESIDENT.md');
      if (!exists(file)) {
        add('WARN', 'resident memory', 'no RESIDENT.md; nothing is injected (fine until you write one)');
        return;
      }
      const chars = [...read(file)].length;
      if (chars === 0) add('WARN', 'resident memory', 'RESIDENT.md is empty; nothing is injected');
      else add('PASS', 'resident memory', chars + ' chars injected every turn');
    });
  }

  // 11. Web search routing: pi-web-access validates searchRouting while loading its
  //     config and throws on an unknown value, so a bad entry breaks web_search.
  //     The allowed values come from the installed package's own source, not a guess.
  guard(() => {
    const configFile = path.join(agent, 'web-search.json');
    const parsed = tryParse(configFile);
    if (!parsed.value) {
      add('WARN', 'web-search routing', 'no readable web-search.json (' + parsed.error + ')');
      return;
    }
    const config = parsed.value;
    if (config.searchRouting === undefined) {
      add('PASS', 'web-search routing', 'no searchRouting block; pi-web-access defaults apply');
      return;
    }
    if (typeof config.searchProvider === 'string' && config.searchProvider !== '') {
      add('PASS', 'web-search routing', 'searchProvider is set, so searchRouting is not parsed');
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

    const fallbackOn = config.searchRouting.fallbackOn;
    if (!Array.isArray(fallbackOn) || fallbackOn.length === 0) {
      add('FAIL', 'web-search fallbackOn', 'must be a non-empty array (pi-web-access throws on load otherwise)');
    } else if (!kinds) {
      add('WARN', 'web-search fallbackOn', 'cannot read VALID_ROUTING_KINDS from pi-web-access ' + version + ' source');
    } else {
      const unknown = fallbackOn.filter((kind) => !kinds.includes(kind));
      if (unknown.length > 0) {
        add('FAIL', 'web-search fallbackOn', 'unsupported: ' + unknown.join(', ') + ' (pi-web-access ' + version
          + ' only accepts ' + kinds.join(', ') + ')');
      } else {
        add('PASS', 'web-search fallbackOn', fallbackOn.join(', ') + ' (all valid in ' + version + ')');
      }
    }

    const routed = config.searchRouting.providers;
    if (!Array.isArray(routed) || routed.length === 0) {
      add('FAIL', 'web-search providers', 'must be a non-empty array');
    } else if (!providers) {
      add('WARN', 'web-search providers', 'cannot read RESOLVED_SEARCH_PROVIDERS from pi-web-access ' + version + ' source');
    } else {
      const unknown = routed.filter((name) => !providers.includes(name));
      const duplicates = routed.filter((name, index) => routed.indexOf(name) !== index);
      if (duplicates.length > 0) {
        add('FAIL', 'web-search providers', 'duplicates rejected by pi-web-access: ' + [...new Set(duplicates)].join(', '));
      } else if (unknown.length > 0) {
        add('WARN', 'web-search providers', 'not in the ' + version + ' provider list: ' + unknown.join(', '));
      } else {
        add('PASS', 'web-search providers', routed.join(' -> ') + ' (all known to ' + version + ')');
      }
    }
  });

  // 12. Subagent runtime config: pi-subagents fails to load the config on an invalid
  //     numeric value, so validate the keys this deployment actually sets.
  guard(() => {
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

  // 13. Credentials: only the reference shape is inspected, never a value.
  guard(() => {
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
            if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(base) || child.length <= 8) local += 1;
            else problems.push(prefix + '.' + key + ' looks like a literal secret; use a $VAR reference');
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

  // 14. codemode.mode: AGENTS.md and APPEND_SYSTEM.md describe the "only" contract.
  guard(() => {
    const codemode = settings.codemode || {};
    if (codemode.mode === 'only') add('PASS', 'codemode', 'mode=only inlineBudget=' + codemode.inlineBudget);
    else {
      add('WARN', 'codemode',
        'mode=' + (codemode.mode || 'unset (default on)') + '; the documented tool contract assumes "only"');
    }
  });

  // 15. Optional: rtk. Missing is not a fault, it only disables command compaction.
  guard(() => {
    try {
      const version = execFileSync('rtk', ['--version'], {
        encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      add('PASS', 'rtk availability', version);
    } catch {
      add('WARN', 'rtk availability', 'not on PATH (optional)');
    }
  });

  // 16. Optional: mcp.json. Only present when an MCP server is configured on purpose.
  guard(() => {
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

main();
