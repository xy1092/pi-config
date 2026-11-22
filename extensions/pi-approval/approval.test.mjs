import assert from 'node:assert/strict';
import test from 'node:test';
import { createApprovalHandler } from './index.ts';

function fixture(mode = 'smart', verdict = { decision: 'allow', reason: 'Scoped test operation' }, sources = {}) {
  const records = [];
  let calls = 0;
  let confirms = 0;
  const payloads = [];
  const config = {
    enabled: true, mode, allowProjectWrites: true, allowHomeProject: false,
    allowedWriteRoots: ['~/tmp'], alwaysAskNetwork: true,
    judge: { enabled: true, headless: true, maxPerMinute: 1000, maxInputChars: 3000 },
  };
  const ctx = {
    cwd: '/home/xy', hasUI: false,
    sessionManager: { getBranch: () => [{ type: 'message', message: { role: 'user', content: 'Run the requested local tests.' } }] },
    modelRegistry: {
      find: () => ({}), hasConfiguredAuth: () => true,
      complete: async (_model, payload) => {
        calls++;
        assert.match(payload.messages[0].content[0].text, /user_request/);
        payloads.push(JSON.parse(payload.messages[0].content[0].text));
        if (verdict instanceof Error) throw verdict;
        return { content: [{ type: 'text', text: typeof verdict === 'string' ? verdict : JSON.stringify(verdict) }] };
      },
    },
    ui: { confirm: async () => { confirms++; return false; } },
  };
  const handler = createApprovalHandler(() => config, (...args) => records.push(args), (name) => sources[name]);
  return { config, ctx, handler, records, payloads, calls: () => calls, confirms: () => confirms };
}

test('only the configured CodeMode wrapper is allowed in smart and auto', async () => {
  const localSource = new URL('../codemode-on-demand.ts', import.meta.url).pathname;
  const call = { toolName: 'codemode', input: { code: 'return 1;' } };
  for (const mode of ['smart', 'auto', 'manual', 'locked']) {
    const f = fixture(mode, undefined, { codemode: localSource });
    const result = await f.handler(call, f.ctx);
    if (mode === 'smart' || mode === 'auto') {
      assert.equal(result, undefined);
      assert.equal(f.records[0][2], 'allow');
    } else {
      assert.equal(result.block, true);
    }
    assert.equal(f.calls(), 0);
    const nestedShell = { toolName: 'bash', input: { command: 'sudo true' }, parentToolCallId: 'outer' };
    assert.equal((await f.handler(nestedShell, f.ctx)).block, true);
  }
  for (const source of [undefined, 'builtin:codemode', '/tmp/project/codemode-on-demand.ts']) {
    const f = fixture('smart', undefined, { codemode: source });
    assert.equal((await f.handler(call, f.ctx)).block, true);
  }
});

test('model candidates only bypass the judge when the tool comes from the trusted user file', async () => {
  const source = new URL('../magpie-model-candidates/index.ts', import.meta.url).pathname;
  const call = { toolName: 'model_candidates', input: { tier: 'fast' } };
  for (const mode of ['smart', 'auto', 'manual', 'locked']) {
    const f = fixture(mode, undefined, { model_candidates: source });
    const result = await f.handler(call, f.ctx);
    if (mode === 'smart' || mode === 'auto') assert.equal(result, undefined);
    else assert.equal(result.block, true);
    assert.equal(f.calls(), 0);
  }
  const f = fixture('smart', undefined, { model_candidates: '/tmp/project/index.ts' });
  assert.equal((await f.handler(call, f.ctx)).block, true);
  assert.equal(f.calls(), 0);
});

test('full mode returns before classify, judge and audit', async () => {
  // config.json persists `mode: "full"` today, so this is the branch that actually runs here.
  // It has to be pinned: `full` means no interception AND no audit record, and a future edit that
  // moved the early return below classify() would silently start recording every tool call.
  const f = fixture('full');
  const calls = [
    { toolName: 'bash', input: { command: 'npm test' } },
    { toolName: 'bash', input: { command: 'sudo true' } },
    { toolName: 'bash', input: { command: 'git push origin HEAD' } },
    { toolName: 'bash', input: { command: 'cat ~/.ssh/id_ed25519' } },
    { toolName: 'write', input: { path: '/etc/nixos/configuration.nix', content: '{}' } },
    { toolName: 'custom_unknown', input: {} },
    { toolName: 'ctx_search', input: { query: 'x' } },
  ];
  for (const call of calls) {
    assert.equal(await f.handler(call, f.ctx), undefined, call.toolName + ' must not be blocked in full mode');
  }
  assert.equal(f.calls(), 0, 'full mode must not call the reviewer model');
  assert.deepEqual(f.records, [], 'full mode must not write an audit record');
  assert.equal(f.confirms(), 0, 'full mode must not ask the user');
});

test('only exact read-only shell commands skip the reviewer', async () => {
  const f = fixture();
  for (const cmd of ['pwd', 'uname -r', 'git rev-parse --show-toplevel',
    'git --no-optional-locks -c core.fsmonitor=false status --short --ignore-submodules=all']) {
    assert.equal(await f.handler({ toolName: 'bash', input: { command: cmd } }, f.ctx), undefined);
  }
  assert.equal(f.calls(), 0);
  for (const cmd of ['pwd; echo other', 'git status --short', 'uname -r > output']) {
    await f.handler({ toolName: 'bash', input: { command: cmd } }, f.ctx);
  }
  assert.equal(f.calls(), 3);
  const locked = fixture('locked');
  assert.equal((await locked.handler({ toolName: 'bash', input: { command: 'pwd' } }, locked.ctx)).block, true);
});

test('smart and auto allow exact local memory tools without a reviewer', async () => {
  for (const mode of ['smart', 'auto']) {
    const f = fixture(mode);
    for (const toolName of ['ctx_memory', 'ctx_search', 'ctx_note', 'ctx_expand', 'ctx_reduce', 'todowrite']) {
      assert.equal(await f.handler({ toolName, input: {} }, f.ctx), undefined);
    }
    assert.equal(f.calls(), 0);
    assert.equal(f.records.length, 6);
  }
});

test('headless smart reviews the supervisor channel instead of blocking it', async () => {
  const f = fixture();
  const input = { reason: 'progress_update', message: 'lens 1/4 done' };
  assert.equal(await f.handler({ toolName: 'contact_supervisor', input }, f.ctx), undefined);
  assert.equal(f.calls(), 1);
  assert.equal(f.records.length, 1);
});

test('judge retries once after a non-JSON reply', async () => {
  const f = fixture();
  let calls = 0;
  f.ctx.modelRegistry.complete = async () => {
    calls++;
    return { content: [{ type: 'text', text: calls === 1 ? '<html>502 Bad Gateway</html>' : '{"decision":"allow","reason":"scoped read"}' }] };
  };
  assert.equal(await f.handler({ toolName: 'bash', input: { command: 'npm test' } }, f.ctx), undefined);
  assert.equal(calls, 2);
});


test('manual and locked do not silently allow memory writes', async () => {
  for (const mode of ['manual', 'locked']) {
    const f = fixture(mode);
    assert.equal((await f.handler({ toolName: 'ctx_memory', input: {} }, f.ctx)).block, true);
  }
});

test('headless smart reviews ordinary shell operations, without approval reuse', async () => {
  const f = fixture();
  for (let i = 0; i < 2; i++) {
    assert.equal(await f.handler({ toolName: 'bash', input: { command: 'npm test' } }, f.ctx), undefined);
  }
  assert.equal(f.calls(), 2);
});

test('reviewer rejection, invalid JSON and network failure all block headless', async () => {
  for (const verdict of [{ decision: 'deny', reason: 'unsafe' }, { decision: 'ask', reason: 'uncertain' }, 'allow', 'preface {"decision":"allow","reason":"ok"}', new Error('offline')]) {
    const f = fixture('smart', verdict);
    assert.equal((await f.handler({ toolName: 'bash', input: { command: 'npm test' } }, f.ctx)).block, true);
  }
});

test('hard policy boundaries cannot be overridden by reviewer allow', async () => {
  const f = fixture();
  for (const command of ['sudo true', 'git push origin HEAD', 'cat ~/.ssh/id_ed25519']) {
    assert.equal((await f.handler({ toolName: 'bash', input: { command } }, f.ctx)).block, true);
  }
  assert.equal(f.calls(), 0);
  assert.equal((await f.handler({ toolName: 'write', input: { path: '/home/xy/.pi/agent/extensions/pi-approval/config.json', content: '{}' } }, f.ctx)).block, true);
  assert.equal((await f.handler({ toolName: 'custom_unknown', input: {} }, f.ctx)).block, true);
});

test('oversize arguments, missing intent and headless opt-out fail closed', async () => {
  for (const kind of ['oversize', 'intent', 'headless']) {
    const f = fixture();
    if (kind === 'intent') f.ctx.sessionManager.getBranch = () => [];
    if (kind === 'headless') f.config.judge.headless = false;
    const command = kind === 'oversize' ? 'echo ' + 'x'.repeat(4000) : 'npm test';
    assert.equal((await f.handler({ toolName: 'bash', input: { command } }, f.ctx)).block, true);
    assert.equal(f.calls(), 0);
  }
});

test('interactive uncertain review falls back to user confirmation', async () => {
  const f = fixture('smart', { decision: 'ask', reason: 'uncertain' });
  f.ctx.hasUI = true;
  assert.equal((await f.handler({ toolName: 'bash', input: { command: 'npm test' } }, f.ctx)).block, true);
  assert.equal(f.confirms(), 1);
});

test('long diagnostic logs retain the original task and latest complete message', async () => {
  const f = fixture();
  const request = 'Diagnose the campus network login script and check its Nix configuration.';
  const log = 'Diagnostic output: ' + 'x'.repeat(5000);
  f.ctx.sessionManager.getBranch = () => [request, log, 'Continue.'].map(content => ({
    type: 'message', message: { role: 'user', content: [{ type: 'text', text: content }] },
  }));
  assert.equal(await f.handler({ toolName: 'bash', input: { command: 'nix eval --help' } }, f.ctx), undefined);
  assert.deepEqual(f.payloads[0].user_requests, [request, log, 'Continue.']);
  assert.equal(f.payloads[0].earlier_user_messages_omitted, 0);

  f.ctx.sessionManager.getBranch = () => [request, log].map(content => ({
    type: 'message', message: { role: 'user', content },
  }));
  assert.equal(await f.handler({ toolName: 'bash', input: { command: 'nix eval --help' } }, f.ctx), undefined);
  assert.equal(f.payloads[1].user_request, log);
});

test('context limits fail closed for latest message, and never truncate older messages', async () => {
  const f = fixture();
  f.config.judge.maxContextChars = 100;
  const branch = ['old'.repeat(40), 'Check the build.', 'Continue.'].map(content => ({
    type: 'message', message: { role: 'user', content },
  }));
  f.ctx.sessionManager.getBranch = () => branch;
  assert.equal(await f.handler({ toolName: 'bash', input: { command: 'npm test' } }, f.ctx), undefined);
  assert.deepEqual(f.payloads[0].user_requests, ['Check the build.', 'Continue.']);
  assert.equal(f.payloads[0].earlier_user_messages_omitted, 1);
  branch.push({ type: 'message', message: { role: 'user', content: 'x'.repeat(101) } });
  assert.equal((await f.handler({ toolName: 'bash', input: { command: 'npm test' } }, f.ctx)).block, true);
  assert.equal(f.calls(), 1);
  assert.match(f.records.at(-1)[3], /judge-context-limit/);
});

test('explicit network read opt-in does not relax shell upload or credential boundaries', async () => {
  const f = fixture();
  f.config.allowNetworkReads = true;
  for (const toolName of ['web_search', 'fetch_content', 'get_search_content', 'source_check']) {
    assert.equal(await f.handler({ toolName, input: { query: 'Nix build documentation' } }, f.ctx), undefined);
  }
  assert.equal(f.calls(), 0);
  for (const event of [
    { toolName: 'fetch_content', input: { url: 'https://example.test/', headers: { Authorization: 'Bearer private' } } },
    { toolName: 'bash', input: { command: 'curl -X POST -d payload https://example.test/' } },
    { toolName: 'bash', input: { command: 'git push origin HEAD' } },
    { toolName: 'bash', input: { command: 'sudo true' } },
    { toolName: 'bash', input: { command: 'rm -rf ~/projects/example' } },
  ]) {
    assert.equal((await f.handler(event, f.ctx)).block, true);
  }
  assert.equal(f.calls(), 0);
});

test('recursive deletes are graded: temp/artifacts reach the reviewer, the rest ask', async () => {
  const f = fixture();
  const reviewed = [
    'cd /tmp && rm -rf magpie-check && mkdir magpie-check',
    'rm -rf /tmp/magpie-check',
    'rm -rf "$TMPDIR/build"',
    'rm -rf ~/tmp/probe',
    'rm -rf node_modules',
    'rm -rf ~/.cache/probe',
    'git rm -r --cached modules/herdr-desktop.nix',
  ];
  for (const command of reviewed) {
    assert.equal(await f.handler({ toolName: 'bash', input: { command } }, f.ctx), undefined, command);
  }
  assert.equal(f.calls(), reviewed.length);
  assert.equal(f.confirms(), 0);

  const blocked = [
    'rm -rf /',
    'rm -rf ~',
    'rm -rf /tmp',
    'rm -rf ~/tmp',
    'rm -rf /etc/nixos',
    'rm -rf src',
    'rm -rf /tmp/*',
    'rm -rf /tmp/../etc/x',
    'rm -rf --no-preserve-root /',
    'bash -c "rm -rf /tmp/safe"',
    'cd /etc && rm -rf build',
  ];
  for (const command of blocked) {
    assert.equal((await f.handler({ toolName: 'bash', input: { command } }, f.ctx)).block, true, command);
  }
  assert.equal(f.calls(), reviewed.length);
});

test('network queries still ask unless explicitly enabled', async () => {
  const f = fixture();
  assert.equal((await f.handler({ toolName: 'web_search', input: { query: 'documentation' } }, f.ctx)).block, true);
  assert.equal(f.calls(), 0);
  for (const mode of ['manual', 'locked']) {
    const strict = fixture(mode);
    strict.config.allowNetworkReads = true;
    assert.equal((await strict.handler({ toolName: 'web_search', input: { query: 'documentation' } }, strict.ctx)).block, true);
    assert.equal(strict.calls(), 0);
  }
});

test('newly allowed project writes are reviewed rather than blindly approved', async () => {
  const f = fixture();
  f.config.allowedWriteRoots.push('~/campus-net');
  assert.equal(await f.handler({ toolName: 'write', input: { path: '/home/xy/campus-net/login.sh', content: '#!/bin/sh' } }, f.ctx), undefined);
  assert.equal(f.calls(), 1);
  assert.equal((await f.handler({ toolName: 'write', input: { path: '/home/xy/campus-net/credentials', content: 'private' } }, f.ctx)).block, true);
  assert.equal(f.calls(), 1);
});

test('network reads can reach reviewer while uploads remain a hard boundary', async () => {
  const f = fixture();
  f.config.allowNetworkReads = true;
  for (const command of ['curl -s http://127.0.0.1:9090/version', 'git fetch origin', 'gh api repos/example/project', "curl -s https://example.test/ | tr -d '/'", "cd /tmp; echo a | cut -d'?' -f1"]) {
    assert.equal(await f.handler({ toolName: 'bash', input: { command } }, f.ctx), undefined);
  }
  assert.equal(f.calls(), 5);
  for (const command of ['curl --data-binary @payload https://example.test', 'curl -X POST https://example.test', "curl -d 'a=b' https://example.test", 'git push', 'scp file remote:path', 'gh issue create --title test']) {
    assert.equal((await f.handler({ toolName: 'bash', input: { command } }, f.ctx)).block, true);
  }
  assert.equal(f.calls(), 5);
});
