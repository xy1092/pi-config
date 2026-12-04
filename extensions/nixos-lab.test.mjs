// nixos-lab 扩展单元测试：命令解析、RPC 拒绝、/full 互斥保护、status 格式化与 lab_exec 参数拼装。

import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXT = path.dirname(fileURLToPath(import.meta.url));
const core = await import(pathToFileURL(path.join(EXT, 'nixos-lab', 'core.ts')).href);

test('parseLabArgs defaults empty input to status and accepts valid subcommands', () => {
  assert.deepEqual(core.parseLabArgs(''), { action: 'status', rest: [] });
  assert.deepEqual(core.parseLabArgs('  UP  '), { action: 'up', rest: [] });
  assert.deepEqual(core.parseLabArgs('  ON  '), { action: 'on', rest: [] });
  assert.deepEqual(core.parseLabArgs('worktree create'), { action: 'worktree', rest: ['create'] });
  const bad = core.parseLabArgs('unknown');
  assert.ok('error' in bad && bad.error.includes('用法: /lab'));
});

test('canEnableLabInContext rejects headless and RPC modes', () => {
  assert.equal(core.canEnableLabInContext({ hasUI: false, mode: 'rpc' }).ok, false);
  assert.equal(core.canEnableLabInContext({ hasUI: true, mode: 'rpc' }).ok, false);
  assert.equal(core.canEnableLabInContext({ hasUI: true, mode: 'tui' }).ok, true);
});

test('isFullModeBlockedByLab blocks /full on when PI_NIXOS_LAB_ACTIVE=1', () => {
  assert.equal(core.isFullModeBlockedByLab({}), false);
  assert.equal(core.isFullModeBlockedByLab({ PI_NIXOS_LAB_ACTIVE: '0' }), false);
  assert.equal(core.isFullModeBlockedByLab({ PI_NIXOS_LAB_ACTIVE: '1' }), true);
});

test('buildLabExecArgv passes fixed exec argv without host shell interpolation', () => {
  assert.deepEqual(core.buildLabExecArgv('systemctl --failed'), [
    'exec',
    '--',
    'bash',
    '-lc',
    'systemctl --failed',
  ]);
  assert.deepEqual(core.buildLabExecArgv('ls -la', '/tmp/work'), [
    'exec',
    '--workdir',
    '/tmp/work',
    '--',
    'bash',
    '-lc',
    'ls -la',
  ]);
});

test('formatLabStatus renders lightweight and container active summaries accurately', () => {
  const unavailable = core.formatLabStatus(false, null);
  assert.match(unavailable, /lightweight \(bwrap\)/);
  assert.match(unavailable, /unavailable/);

  const active = core.formatLabStatus(true, {
    container: 'pi-lab',
    state: 'running',
    ctlReady: true,
    transport: 'nixos-container',
    flakeDir: '/home/xy/tmp/nixos-lab-wt',
    memoryBytes: 64 * 1024 * 1024,
    failedUnits: 0,
  });
  assert.match(active, /full \(pi-lab container\)/);
  assert.match(active, /nixos-container/);
  assert.match(active, /64 MiB/);
  assert.match(active, /失败单元: 0/);
});
