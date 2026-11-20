// The docs' bash blocks are instructions, not illustration: an operator pastes them. Three
// review rounds in a row found blocks that could not run at all (`git checkout -- <file>`,
// `git revert <SHA>`, `truncate -s 50% <file>` - the angle brackets are shell redirections, so
// `bash -n` exits 2), and a rollback block that could delete the production database before it
// proved the restore worked. Both classes are checkable, so they are checked here:
//
//   1. every ```bash fence in docs/ and AGENTS.md parses (`bash -n`);
//   2. the pi-knowledge rollback block, run against a sandboxed $HOME and stub `restic`/`mv`,
//      never touches the live database when the restore is bad, and puts the old one back when
//      the swap fails halfway;
//   3. the snapshot selection in both rollback blocks picks by exact path set instead of
//      relying on `--latest 1` (which is per host+paths group: two hosts that backed up the
//      same pair with the same tag produce two rows).
//
// Inventory - 5 cases. Nothing here needs the real Restic repository or root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(AGENT, 'docs');

/** Every ```bash block of a markdown file, with the line number it starts on. */
function bashFences(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const fences = [];
  let inside = false;
  let lang = '';
  let body = [];
  let start = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const open = /^```(\S*)\s*$/.exec(lines[i]);
    if (!inside && open) {
      inside = true;
      lang = open[1];
      body = [];
      start = i + 2;
      continue;
    }
    if (inside && /^```\s*$/.test(lines[i])) {
      inside = false;
      if (lang === 'bash') fences.push({ file, start, text: body.join('\n') });
      continue;
    }
    if (inside) body.push(lines[i]);
  }
  return fences;
}

const markdownFiles = () => [
  path.join(AGENT, 'AGENTS.md'),
  ...fs.readdirSync(DOCS).filter((name) => name.endsWith('.md')).sort().map((name) => path.join(DOCS, name)),
];

/** `bash -n` on one snippet: '' when it parses, the first error line when it does not. */
function syntaxError(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-fence-'));
  const file = path.join(dir, 'snippet.sh');
  fs.writeFileSync(file, text + '\n');
  const result = spawnSync('bash', ['-n', file], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  if (result.status === 0) return '';
  return String(result.stderr).trim().split('\n').slice(0, 2).join(' | ');
}

test('every bash fence in the docs parses, and the checker catches a bad one', () => {
  // Negative case first: the exact shape that failed three reviews must be flagged, otherwise a
  // green run below proves nothing about the checker.
  for (const bad of ['git add <本次改动文件>', 'git revert <SHA>', 'truncate -s 50% <file>']) {
    assert.notEqual(syntaxError(bad), '', JSON.stringify(bad) + ' must not parse');
  }
  assert.equal(syntaxError('FILE=README.md\ngit add -- "$FILE"'), '');

  const failures = [];
  let count = 0;
  for (const file of markdownFiles()) {
    for (const fence of bashFences(file)) {
      count += 1;
      const problem = syntaxError(fence.text);
      if (problem !== '') {
        failures.push(path.relative(AGENT, file) + ':' + fence.start + ' -> ' + problem
          + '\n    ' + fence.text.split('\n').slice(0, 3).join('\n    '));
      }
    }
  }
  assert.ok(count >= 20, 'the docs are expected to carry at least 20 bash blocks, found ' + count);
  assert.deepEqual(failures, [], 'these fences cannot be pasted:\n' + failures.join('\n'));
});

/** The python program a rollback block pipes stdin into. */
function selectionProgram(file) {
  const fence = bashFences(file).find((entry) => entry.text.includes('snapshots --tag')
    && entry.text.includes('python3 -c'));
  assert.ok(fence, 'no snapshot-selection fence in ' + file);
  // The python program uses only double quotes, so the first `'` after the marker closes it.
  const marker = "python3 -c '";
  const at = fence.text.indexOf(marker);
  assert.ok(at >= 0, 'cannot locate python3 -c in ' + file + ':' + fence.start);
  const rest = fence.text.slice(at + marker.length);
  const end = rest.indexOf("'");
  assert.ok(end > 0, 'unterminated python program in ' + file + ':' + fence.start);
  return rest.slice(0, end);
}

const runSelection = (program, rows) => spawnSync('python3', ['-c', program], {
  input: JSON.stringify(rows), encoding: 'utf8',
});

test('snapshot selection takes the newest exact path set, never --latest 1', () => {
  const program = selectionProgram(path.join(DOCS, 'pi-knowledge-validation.md'));
  // Shape taken from a real restic 0.18.1 `snapshots --json`: the same pair of paths, backed up
  // by two hosts with the same tag. `--latest 1` (grouped by host+paths) returns both rows, so
  // the old `assert len(rows)==1` exited 1 on a healthy repository.
  const pair = ['/home/xy/.pi/knowledge', '/home/xy/.pi/agent/settings.json'];
  const rows = [
    { short_id: 'aaaaaaaa', time: '2026-11-20T10:00:00Z', hostname: 'nixos', paths: pair },
    { short_id: 'bbbbbbbb', time: '2026-11-20T12:00:00Z', hostname: 'other', paths: pair },
    { short_id: 'cccccccc', time: '2026-11-20T13:00:00Z', hostname: 'nixos', paths: ['/home/xy/.pi/knowledge'] },
  ];
  const picked = runSelection(program, rows);
  assert.equal(picked.status, 0, picked.stderr);
  assert.equal(picked.stdout.trim(), 'bbbbbbbb', 'the newest snapshot with the exact pair wins');

  // Fail closed: no snapshot with that exact path set is an error, not an empty ID that the
  // following `restore` would run with.
  const missing = runSelection(program, rows.slice(2));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no snapshot with exactly/);

  // The upgrade doc selects the other pair (agent dir + cortexkit config) the same way.
  const upgrade = selectionProgram(path.join(DOCS, 'pi-upgrade.md'));
  const upgradeRows = [
    { short_id: 'dddddddd', time: '2026-11-20T09:00:00Z', hostname: 'nixos',
      paths: ['/home/xy/.pi/agent', '/home/xy/.config/cortexkit', '/home/xy/.pi/knowledge'] },
    { short_id: 'eeeeeeee', time: '2026-11-20T09:30:00Z', hostname: 'nixos',
      paths: ['/home/xy/.pi/agent', '/home/xy/.config/cortexkit'] },
  ];
  const upgradePick = runSelection(upgrade, upgradeRows);
  assert.equal(upgradePick.status, 0, upgradePick.stderr);
  assert.equal(upgradePick.stdout.trim(), 'eeeeeeee', 'a superset path set is a different group');
});

/** Resolve a command on the real PATH, so a stub can delegate to it without hard-coding /bin. */
function realCommand(name) {
  for (const dir of String(process.env.PATH || '').split(':')) {
    if (dir === '') continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  throw new Error('cannot find ' + name + ' on PATH');
}

/**
 * Run the rollback fence from docs/pi-knowledge-validation.md against a sandbox.
 *
 * `HOME` is a temp directory, so `~/...` in the fence resolves inside the sandbox; `restic`,
 * `mv` and `date` are stubs on PATH that the assertions can steer. Nothing outside the sandbox
 * is read or written, and the real repository is never opened.
 */
function rollbackSandbox(options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-rollback-'));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });

  // The live database and the upgraded settings.json the fence has to replace.
  fs.mkdirSync(path.join(home, '.pi', 'knowledge'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'knowledge', 'knowledge.db'), options.liveDb || 'SQLite format 3 live\n');
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'settings.json'),
    JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }));

  // Stub restic: `snapshots --tag … --json` lists one snapshot of the pair; `snapshots ID`
  // prints its metadata; `restore` writes the tree the snapshot would restore - or, when the
  // scenario says the snapshot has no database, only the settings file.
  fs.writeFileSync(path.join(bin, 'restic'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'case "$*" in',
    '  *snapshots*--json*)',
    "    printf '%s' '[{\"short_id\":\"abc12345\",\"time\":\"2026-11-20T10:00:00Z\",\"hostname\":\"nixos\","
      + "\"paths\":[\"/home/xy/.pi/knowledge\",\"/home/xy/.pi/agent/settings.json\"]}]'",
    '    ;;',
    '  *snapshots*)',
    "    printf '%s\\n' 'abc12345  nixos  pre-knowledge-upgrade  /home/xy/.pi/knowledge  /home/xy/.pi/agent/settings.json'",
    '    ;;',
    '  *restore*)',
    '    target="${@: -1}"',
    '    mkdir -p "$target/home/xy/.pi/agent"',
    "    printf '%s' '{\"packages\": [\"npm:pi-knowledge@0.12.0\"]}' > \"$target/home/xy/.pi/agent/settings.json\"",
    options.snapshotHasDb === false
      ? '    mkdir -p "$target/home/xy/.pi/knowledge"'
      : "    mkdir -p \"$target/home/xy/.pi/knowledge\"\n    printf 'SQLite format 3 restored\\n' > \"$target/home/xy/.pi/knowledge/knowledge.db\"",
    '    ;;',
    '  *) exit 2 ;;',
    'esac',
  ].join('\n'));
  // Stub mv: the scenario can make the second move (the swap) fail.
  fs.writeFileSync(path.join(bin, 'mv'), [
    '#!/usr/bin/env bash',
    'counter="' + path.join(root, 'mv-count') + '"',
    'n=0; test -f "$counter" && n=$(cat "$counter")',
    'n=$((n + 1)); printf "%s" "$n" > "$counter"',
    'if [ "' + (options.failSecondMv ? '1' : '0') + '" = "1" ] && [ "$n" = "2" ]; then',
    '  echo "stub mv: second move fails" >&2',
    '  exit 1',
    'fi',
    'exec "' + realCommand('mv') + '" "$@"',
  ].join('\n'));
  fs.chmodSync(path.join(bin, 'restic'), 0o755);
  fs.chmodSync(path.join(bin, 'mv'), 0o755);

  const fence = bashFences(path.join(DOCS, 'pi-knowledge-validation.md'))
    .find((entry) => entry.text.includes('set -euo pipefail') && entry.text.includes('restic'));
  assert.ok(fence, 'no rollback fence found in docs/pi-knowledge-validation.md');
  const script = path.join(root, 'rollback.sh');
  fs.writeFileSync(script, fence.text + '\n');

  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: { PATH: bin + ':' + process.env.PATH, HOME: home, REPO: path.join(root, 'repo') },
  });
  return { root, home, result };
}

const dbAt = (home) => path.join(home, '.pi', 'knowledge', 'knowledge.db');
const backupsAt = (home) => fs.readdirSync(path.join(home, '.pi'))
  .filter((name) => name.startsWith('knowledge.pre-restore.'));

test('the rollback block swaps in a verified restore and keeps the old database', () => {
  const { root, home, result } = rollbackSandbox({});
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(dbAt(home), 'utf8'), 'SQLite format 3 restored\n');
    const backups = backupsAt(home);
    assert.equal(backups.length, 1, 'the old database must be kept, not deleted');
    assert.equal(fs.readFileSync(path.join(home, '.pi', backups[0], 'knowledge.db'), 'utf8'),
      'SQLite format 3 live\n');
    // And the settings file comes back from the same snapshot, not from a git index.
    assert.match(fs.readFileSync(path.join(home, '.pi', 'agent', 'settings.json'), 'utf8'),
      /npm:pi-knowledge@0\.12\.0/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a snapshot without a database aborts before the live one is moved', () => {
  // The review's case: `restore` succeeds (so `set -e` is happy) but this snapshot has no
  // knowledge.db; a reused restore target holding an old file made the gate pass anyway.
  const { root, home, result } = rollbackSandbox({ snapshotHasDb: false });
  try {
    assert.notEqual(result.status, 0, 'the block must stop when the restore has no database');
    assert.equal(fs.readFileSync(dbAt(home), 'utf8'), 'SQLite format 3 live\n',
      'the live database must still be in place');
    assert.deepEqual(backupsAt(home), [], 'nothing may be moved before the restore is verified');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a failed swap puts the old database back', () => {
  const { root, home, result } = rollbackSandbox({ failSecondMv: true });
  try {
    assert.notEqual(result.status, 0, 'a failed swap is an error');
    assert.equal(fs.readFileSync(dbAt(home), 'utf8'), 'SQLite format 3 live\n',
      'the old database must be restored to its place, not left in the backup name only');
    assert.deepEqual(backupsAt(home), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
