#!/usr/bin/env node
// Opt-in evaluation of an isolated package. No public requests; no production imports.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
const args = process.argv.slice(2);
const temp = fs.realpathSync(path.join(os.homedir(), 'tmp'));
let packageDir = path.join(temp, 'pi-web-access-0.48.0/package');
if (args.length === 2 && args[0] === '--package-dir') packageDir = path.resolve(args[1]);
else if (args.length) { console.error('Usage: --package-dir ISOLATED_PACKAGE'); process.exit(2); }
packageDir = fs.realpathSync(packageDir);
if (!packageDir.startsWith(temp + path.sep) || packageDir.includes('/node_modules/')) {
  console.error('Extract package under ~/tmp outside node_modules before evaluation'); process.exit(2);
}
const isolated = fs.mkdtempSync(path.join(temp, 'pi-web-eval-agent-'));
const originalEnv = { ...process.env };
const originalFetch = globalThis.fetch;
try {
  for (const key of Object.keys(process.env)) {
    if (/API_KEY|TOKEN|SECRET|PASSWORD|PI_|FEYNMAN_|XDG_CONFIG_HOME/.test(key)) delete process.env[key];
  }
  Object.assign(process.env, { HOME: isolated, PI_CODING_AGENT_DIR: isolated,
    EXA_API_KEY: 'synthetic', BRAVE_API_KEY: 'synthetic', PI_ALLOW_BROWSER_COOKIES: '0' });
  fs.writeFileSync(path.join(isolated, 'web-search.json'), JSON.stringify({
    allowBrowserCookies: false, exaApiKey: 'synthetic', braveApiKey: 'synthetic',
    searchRouting: { providers: ['exa', 'brave'], fallbackOn: ['empty', 'domain-miss'] },
  }));
  let scenario = 'empty';
  let calls = [];
  globalThis.fetch = async (input) => {
    const host = new URL(String(input)).hostname;
    calls.push(host);
    if (host === 'api.exa.ai') return Response.json({ results: scenario === 'empty' ? []
      : [{ title: 'wrong', url: 'https://wrong.example/x', text: 'synthetic' }] });
    if (host === 'api.search.brave.com') return Response.json({ web: { results: [
      { title: 'hit', url: 'https://wanted.example/x', description: 'synthetic' },
    ] } });
    throw Error('unexpected outbound request blocked');
  };
  const module = await import(pathToFileURL(path.join(packageDir, 'gemini-search.ts')).href);
  assert.deepEqual(module.getConfiguredSearchRouting().fallbackOn, ['empty', 'domain-miss']);
  const version = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')).version;
  console.log(`PASS ${version} accepts empty/domain-miss`);
  for (const mode of ['empty', 'domain-miss']) {
    scenario = mode;
    for (const provider of [undefined, 'auto']) {
      calls = [];
      const result = await module.search('synthetic', { ...(provider ? { provider } : {}),
        ...(mode === 'domain-miss' ? { domainFilter: ['wanted.example'] } : {}) });
      assert.equal(result.provider, 'brave');
      assert.deepEqual(calls, ['api.exa.ai', 'api.search.brave.com']);
      assert.equal(result.results.length, 1);
      console.log(JSON.stringify({ scenario: mode, provider: provider ?? 'omitted',
        calls, resultProvider: result.provider, results: result.results.length }));
    }
  }
} finally {
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, originalEnv);
  fs.rmSync(isolated, { recursive: true, force: true });
}
