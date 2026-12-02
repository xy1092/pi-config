#!/usr/bin/env node
// Isolated, opt-in request probe. Never records a prompt, credential or tool result.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARKER = 'PI_RUNTIME_SYNTHETIC_RESIDENT_7319';
export function summarizeRequest(row, bytes) {
  const tools = (row.tools || []).map((tool) => ({ name: tool.function?.name ?? tool.name,
    bytes: Buffer.byteLength(JSON.stringify(tool)) }));
  const system = (row.messages || []).filter((m) => ['system', 'developer'].includes(m.role));
  return { requestBytes: bytes, toolBytes: Buffer.byteLength(JSON.stringify(row.tools || [])), tools,
    residentMarker: system.some((m) => JSON.stringify(m.content).includes(MARKER)) };
}
export async function observeContracts(cwd) {
  const load = (rel) => import(pathToFileURL(path.join(ROOT, 'npm/node_modules/pi-subagents/src', rel)).href);
  const budget = await load('runs/shared/tool-budget.js');
  const depth = await load('shared/types.js');
  const { resolvePiLaunchToolPlan } = await load('runs/shared/child-tool-plan.js');
  const policy = { soft: 1, hard: 1, block: ['read'] };
  const ambient = resolvePiLaunchToolPlan({ tools: ['read'], cwd, requiredExtensions: [] });
  const explicit = resolvePiLaunchToolPlan({ tools: ['read'], cwd, requiredExtensions: [], extensions: [] });
  return { evidence: 'shared-runtime-functions-only; no child launched',
    budget: { atHardAllowed: !budget.shouldBlockToolForBudget(policy, 'read', 1),
      overHardBlocked: budget.shouldBlockToolForBudget(policy, 'read', 2),
      outcome: budget.toolBudgetState(policy, 2, 'read').outcome },
    depth: depth.checkSubagentDepth(1, { depth: 1, maxDepth: 1 }),
    extensionPlan: { defaultAmbientAllowed: !ambient.disableAmbientExtensions,
      explicitEmptyDisablesAmbient: explicit.disableAmbientExtensions },
    foreground: 'TODO real child observation by parent session',
    background: 'TODO real child observation by parent session' };
}
async function runProbe(requestedDir) {
  const temp = fs.realpathSync(path.join(os.homedir(), 'tmp'));
  let dir;
  if (requestedDir) {
    dir = path.resolve(requestedDir);
    const parent = fs.realpathSync(path.dirname(dir));
    if (!parent.startsWith(temp + path.sep) && parent !== temp) throw Error('agent-dir must be under ~/tmp');
    if (fs.existsSync(dir)) throw Error('agent-dir must not already exist');
    fs.mkdirSync(dir, { mode: 0o700 });
  } else dir = fs.mkdtempSync(path.join(temp, 'pi-runtime-probe-'));
  const write = (name, data) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data));
  };
  const records = [];
  let rejectedRequests = 0;
  const server = http.createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (Buffer.byteLength(raw) > 2_000_000) throw Error('request too large');
      }
      records.push(summarizeRequest(JSON.parse(raw), Buffer.byteLength(raw)));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const emit = (delta, finish_reason) => res.write('data: ' + JSON.stringify({
        id: 'synthetic-probe', object: 'chat.completion.chunk', created: 1, model: 'probe',
        choices: [{ index: 0, delta, finish_reason }],
      }) + '\n\n');
      emit({ role: 'assistant', content: 'probe complete' }, null);
      emit({}, 'stop');
      res.end('data: [DONE]\n\n');
    } catch { rejectedRequests++; res.writeHead(400); res.end(); }
  });
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const production = JSON.parse(fs.readFileSync(path.join(ROOT, 'settings.json'), 'utf8'));
    write('settings.json', { packages: [], defaultProvider: 'probe', defaultModel: 'probe',
      defaultThinkingLevel: 'off', defaultTools: production.defaultTools, codemode: production.codemode,
      compaction: { enabled: false }, retry: { enabled: false }, extensions: ['-builtin:codemode'] });
    write('models.json', { providers: { probe: { baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: 'synthetic', api: 'openai-completions', models: [{ id: 'probe', name: 'probe',
        reasoning: false, input: ['text'], contextWindow: 32768, maxTokens: 256,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } });
    write('memory/RESIDENT.md', MARKER + '\n');
    write('web-search.json', { allowBrowserCookies: false });
    write('extensions/subagent/config.json', { scheduledRuns: { enabled: false }, missions: { enabled: false } });
    const extensions = ['extensions/codemode-on-demand.ts', 'extensions/resident-memory.ts',
      'extensions/magpie-model-candidates/index.ts'];
    // `pi-ask-user` was replaced by `pi-native-questions` when the question tool became
    // `ask_user_question`; naming the old package made every run die with ENOENT while looking
    // like a probe failure. Each package declares its own entry points in package.json `pi.extensions`.
    for (const name of ['pi-native-questions', 'pi-subagents', 'pi-web-access', 'pi-knowledge']) {
      const base = path.join(ROOT, 'npm/node_modules', name);
      const pkg = JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8'));
      for (const entry of pkg.pi.extensions) extensions.push(path.join(base, entry));
    }
    // The local extension that registers exec_command / pty_session / write_stdin. It lives under
    // $HOME/.pi/vendor and is installed through settings.packages, so the probe has to name it
    // explicitly: a request that never loads it cannot prove the shell tool surface is intact.
    const codexExec = path.join(os.homedir(), '.pi', 'vendor', 'pi-codex-exec');
    const codexPkg = JSON.parse(fs.readFileSync(path.join(codexExec, 'package.json'), 'utf8'));
    for (const entry of codexPkg.pi.extensions) extensions.push(path.join(codexExec, entry));
    const env = { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: path.join(dir, 'home'),
      XDG_CONFIG_HOME: path.join(dir, 'config'), XDG_CACHE_HOME: path.join(dir, 'cache'),
      PI_CODING_AGENT_DIR: dir, PI_MAGIC_CONTEXT_OFF: '1', PI_KNOWLEDGE_DIR: path.join(dir, 'knowledge'),
      PI_RESIDENT_MEMORY_FILE: path.join(dir, 'memory/RESIDENT.md'), PI_RESIDENT_MEMORY_BUDGET: '6000',
      PI_OFFLINE: '1', PI_ALLOW_BROWSER_COOKIES: '0', FEYNMAN_ALLOW_BROWSER_COOKIES: '0' };
    fs.mkdirSync(env.HOME, { recursive: true });
    const args = ['--offline', '--no-session', '--no-extensions', '--no-skills', '--no-mcp',
      '--no-context-files', '--no-prompt-templates', '--no-themes', '--mode', 'json', '-p'];
    for (const extension of extensions) args.push('-e', path.resolve(ROOT, extension));
    args.push('Return probe complete. Do not call any tools.');
    const outcome = await new Promise((resolve, reject) => {
      const child = spawn('/run/current-system/sw/bin/pi', args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let loadErrors = false;
      let tail = '';
      const timer = setTimeout(() => child.kill('SIGKILL'), 45000);
      child.stdout.on('data', (chunk) => { stdoutBytes += chunk.length; });
      child.stderr.on('data', (chunk) => {
        stderrBytes += chunk.length;
        tail = (tail + chunk.toString()).slice(-8192);
        loadErrors ||= /error|failed/i.test(tail);
      });
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdoutBytes, stderrBytes, loadErrors }); });
    });
    const previousAgent = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = dir;
    let contracts;
    try { contracts = await observeContracts(dir); }
    finally {
      if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgent;
    }
    const ok = outcome.code === 0 && !outcome.loadErrors && rejectedRequests === 0 && records.length > 0
      && records.every((r) => r.residentMarker && r.tools.some((t) => t.name === 'codemode'))
      && contracts.budget.overHardBlocked && contracts.depth.blocked;
    console.log(JSON.stringify({ ok, scope: 'isolated selected extensions; MC/approval excluded',
      requests: records, process: outcome, contracts }, null, 2));
    return ok;
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === '--help') {
    console.log('Opt-in: node scripts/pi-runtime-probe.mjs --yes [--agent-dir NEW_DIR_UNDER_HOME_TMP]');
    console.log('Default: no process, no files, no model request. --yes uses a local synthetic endpoint.');
    console.log('TODO: parent session must observe real foreground/background children; shared functions alone do not prove execution.');
  } else if (args[0] !== '--yes' || !(args.length === 1 || (args.length === 3 && args[1] === '--agent-dir'))) {
    console.error('Invalid arguments; use --help'); process.exitCode = 2;
  } else {
    try { process.exitCode = await runProbe(args[2]) ? 0 : 1; }
    catch { console.error('FAIL isolated probe setup/execution; raw logs suppressed'); process.exitCode = 1; }
  }
}
