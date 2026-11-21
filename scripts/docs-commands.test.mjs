// The docs' bash blocks are instructions, not illustration: an operator pastes them. Three
// review rounds in a row found blocks that could not run at all (`git checkout -- <file>`,
// `git revert <SHA>`, `truncate -s 50% <file>` - the angle brackets are shell redirections, so
// `bash -n` exits 2), and a rollback block that could delete the production database before it
// proved the restore worked. Both classes are checkable, so they are checked here:
//
//   1. every ```bash fence in docs/ and AGENTS.md parses (`bash -n`) - including the fences
//      indented inside numbered lists, which a `^```` scanner silently skipped;
//   2. the pi-knowledge rollback block, run against a sandboxed $HOME and stub `restic`/`mv`,
//      never touches the live database when the restore is bad, and puts the old one back when
//      the swap fails halfway;
//   3. the snapshot selection in both rollback blocks picks by exact path set AND by instant
//      (restic writes RFC3339 with offsets, so `17:00:00+09:00` sorts after `16:00:00Z` as a
//      string while being an hour older);
//   4. rules about pasted commands that a syntax check cannot see: one block never runs two
//      rollback mechanisms, a restore target is always a fresh `mktemp -d`, and `--ready`'s exit
//      code is checked instead of ignored.
//
// Inventory - 8 cases. Nothing here needs the real Restic repository or root.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(AGENT, 'docs');

/**
 * Every ```bash block of a markdown file, with the line number it starts on.
 *
 * Fences may be indented: docs/pi-knowledge-validation.md puts three `bash` blocks inside
 * numbered list items, and the old `/^```/` scanner stepped over them without a word, so the
 * "every bash fence parses" claim covered 5 of 8 blocks there.
 */
function bashFences(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const fences = [];
  let open = null;
  for (let i = 0; i < lines.length; i += 1) {
    const opening = /^(\s*)```(\S*)\s*$/.exec(lines[i]);
    if (!open && opening) {
      open = { lang: opening[2], indent: opening[1].length, body: [], start: i + 2 };
      continue;
    }
    if (open && /^\s*```\s*$/.test(lines[i])) {
      const fence = open;
      open = null;
      if (fence.lang === 'bash') {
        fences.push({ file, start: fence.start, text: fence.body.map((line) => {
          let strip = 0;
          while (strip < fence.indent && line[strip] === ' ') strip += 1;
          return line.slice(strip);
        }).join('\n') });
      }
      continue;
    }
    if (open) open.body.push(lines[i]);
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

/** Test files the repo tracks, relative to the agent dir. */
function trackedTestFiles() {
  const result = spawnSync('git', ['-C', AGENT, 'ls-files', '--', '*.test.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'git ls-files failed: ' + result.stderr);
  return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean).sort();
}

test('the test-file list in docs/pi-upgrade.md matches the repository', () => {
  // The doc said "these 7 *.test.mjs" while the repository tracked 8; the missing one carried 9
  // cases. A hand-maintained list drifts, so it is compared against git.
  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md')).find((entry) => entry.text.includes('node --test'));
  assert.ok(fence, 'no `node --test` fence in docs/pi-upgrade.md');
  const listed = [...new Set((fence.text.match(/[\w./-]+\.test\.mjs/g) || []))].sort();
  assert.deepEqual(listed, trackedTestFiles(),
    'docs/pi-upgrade.md:' + fence.start + ' must list exactly the tracked *.test.mjs files');

  // The extractor itself has to notice a missing entry, otherwise the check above is vacuous.
  const short = listed.slice(1).join(' ');
  assert.notDeepEqual([...new Set((short.match(/[\w./-]+\.test\.mjs/g) || []))].sort(), trackedTestFiles());

  // The explicit entry point must derive its list from git too, not from a second hand-written
  // array that can drift from this one.
  const runner = fs.readFileSync(path.join(AGENT, 'scripts', 'run-tests.sh'), 'utf8');
  assert.match(runner, /git ls-files -- '\*\.test\.mjs'/, 'run-tests.sh must list tracked test files');
  assert.match(runner, /exec node --test/, 'run-tests.sh must hand the list to node --test');
  assert.doesNotMatch(runner, /pi-doctor\.test\.mjs/, 'run-tests.sh must not hard-code file names');
});

/** A block that would run two different rollback mechanisms if pasted whole. */
function rollbackMechanisms(text) {
  return text.includes('git restore') && text.includes('git revert');
}

/** A restore that writes into a fixed path, or is verified with `ls` instead of a file test. */
function restoreTargetProblem(text) {
  if (!/restic .*restore/.test(text)) return '';
  if (/--target\s+\/tmp\/restore\b/.test(text)) return 'restores into the fixed /tmp/restore';
  if (!/mktemp -d/.test(text)) return 'does not restore into a fresh mktemp -d';
  if (/^\s*ls\s+\$TMPROOT/m.test(text)) return 'verifies the restore with ls';
  return '';
}

/** A backup entry whose `--ready` exit code is dropped. */
function readyGuardProblem(text) {
  if (!text.includes('--ready')) return '';
  if (/if\s+!\s+\S*backup-restic\.sh\s+--ready/.test(text)) return '';
  return 'calls --ready without checking its exit code';
}

test('a pasted block never mixes rollback mechanisms or ignores a preflight exit code', () => {
  // Negative cases first: each rule must flag the shape the review found.
  assert.equal(rollbackMechanisms('git restore -- AGENTS.md\ngit revert --no-edit HEAD'), true);
  assert.equal(rollbackMechanisms('git restore -- AGENTS.md'), false);
  assert.equal(restoreTargetProblem('restic -r "$REPO" restore "$SNAP" --target /tmp/restore'),
    'restores into the fixed /tmp/restore');
  assert.equal(restoreTargetProblem('restic -r "$REPO" restore "$SNAP" --target "$T"\nls "$T/home"'),
    'does not restore into a fresh mktemp -d');
  assert.equal(readyGuardProblem('~/.pi/agent/scripts/backup-restic.sh --ready'),
    'calls --ready without checking its exit code');
  assert.equal(readyGuardProblem('if ! ~/.pi/agent/scripts/backup-restic.sh --ready; then exit 1; fi'), '');

  // And the shipped docs must pass every rule.
  const problems = [];
  for (const file of markdownFiles()) {
    for (const fence of bashFences(file)) {
      const where = path.relative(AGENT, file) + ':' + fence.start;
      if (rollbackMechanisms(fence.text)) problems.push(where + ' runs git restore and git revert together');
      const target = restoreTargetProblem(fence.text);
      if (target) problems.push(where + ' ' + target);
      const ready = readyGuardProblem(fence.text);
      if (ready) problems.push(where + ' ' + ready);
    }
  }
  assert.deepEqual(problems, []);
});

/** The python program a rollback block pipes stdin into. */
function selectionProgram(file) {
  // `restore` too: docs/pi-knowledge-validation.md also has an indented selector after the
  // backup step (it prints `short_id time` for a single path), and that one is not a rollback.
  const fence = bashFences(file).find((entry) => entry.text.includes('snapshots --tag')
    && entry.text.includes('python3 -c') && entry.text.includes('restore'));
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

  // restic writes RFC3339 with an offset. String order put `17:00:00+09:00` after `16:00:00Z`
  // even though it happened an hour earlier, so the selectors rolled back to the older data.
  const offsets = [
    { short_id: '11111111', time: '2026-11-20T17:00:00+09:00', hostname: 'nixos', paths: pair },
    { short_id: '22222222', time: '2026-11-20T16:00:00Z', hostname: 'nixos', paths: pair },
  ];
  for (const file of ['pi-knowledge-validation.md', 'pi-upgrade.md']) {
    const program = selectionProgram(path.join(DOCS, file));
    const picked = runSelection(program, file === 'pi-upgrade.md'
      ? offsets.map((row) => ({ ...row, paths: ['/home/xy/.pi/agent', '/home/xy/.config/cortexkit'] }))
      : offsets);
    assert.equal(picked.status, 0, file + ': ' + picked.stderr);
    assert.equal(picked.stdout.trim(), '22222222',
      file + ' must pick 16:00Z (the later instant), not 17:00+09:00');
  }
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

const SQLITE_HEADER = 'SQLite format 3\u0000';

/**
 * The bytes the stub restore writes as knowledge.db.
 *
 * A real database is at least 512 bytes and starts with `SQLite format 3` plus a NUL. The
 * scenarios steer the header and the size: the review's fake file was 15 bytes (the header
 * without the NUL), which a `head -c 15 | grep -q` gate accepted while SQLite said
 * "file is not a database".
 */
function restoredDbBytes(options) {
  const header = options.restoredDbHeader === undefined ? SQLITE_HEADER : options.restoredDbHeader;
  const size = options.restoredDbSize === undefined ? 512 : options.restoredDbSize;
  const buffer = Buffer.alloc(size);
  Buffer.from(header, 'binary').copy(buffer, 0, 0, Math.min(header.length, size));
  return buffer;
}

/** Single-quoted shell string (base64 never contains a quote, but keep it honest). */
const shQuote = (text) => "'" + String(text).split("'").join("'\\''") + "'";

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

  const restoredSettings = options.snapshotSettings === undefined
    ? JSON.stringify({ packages: ['npm:pi-knowledge@0.12.0'] })
    : options.snapshotSettings;

  // Stub restic: `snapshots --tag … --json` lists one snapshot of the pair; `snapshots ID`
  // prints its metadata; `restore` writes the tree the snapshot would restore - or, when the
  // scenario says the snapshot has no database/settings file, only the other half.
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
    options.snapshotSettings === false
      ? '    :'
      : '    printf %s ' + shQuote(Buffer.from(restoredSettings, 'utf8').toString('base64'))
        + ' | base64 -d > "$target/home/xy/.pi/agent/settings.json"',
    options.snapshotHasDb === false
      ? '    mkdir -p "$target/home/xy/.pi/knowledge"'
      : '    mkdir -p "$target/home/xy/.pi/knowledge"\n    printf %s '
        + shQuote(restoredDbBytes(options).toString('base64'))
        + ' | base64 -d > "$target/home/xy/.pi/knowledge/knowledge.db"',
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

/**
 * Run the nix generation-comparison block of docs/pi-upgrade.md against a fake profile.
 *
 * The block reads `/nix/var/nix/profiles`, so the fence text is rewritten to point at a temp
 * directory: generations 1-4 exist as links and `system` points at one of them. That is the
 * review's layout (`1, 2*, 3, 4`), where `test --rollback` picks the NEWEST generation (4) and
 * the operator would be moved forward, not back.
 */
function nixGuardSandbox(currentGeneration) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nix-profiles-'));
  for (const generation of [1, 2, 3, 4]) {
    // Dangling links are enough: the block only reads link names (`readlink`, `ls -d`).
    fs.symlinkSync('/nix/store/fake-generation-' + generation,
      path.join(profile, 'system-' + generation + '-link'));
  }
  fs.symlinkSync(path.join(profile, 'system-' + currentGeneration + '-link'), path.join(profile, 'system'));

  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md'))
    .find((entry) => entry.text.includes('current=$CUR highest=$TOP'));
  assert.ok(fence, 'no generation-comparison block in docs/pi-upgrade.md');
  const script = path.join(profile, 'guard.sh');
  fs.writeFileSync(script, fence.text.split('/nix/var/nix/profiles').join(profile) + '\n');
  const result = spawnSync('bash', [script], { encoding: 'utf8' });
  return { profile, result };
}

test('the nix generation guard refuses to roll back from a non-highest generation', () => {
  const mismatched = nixGuardSandbox(2);
  try {
    assert.notEqual(mismatched.result.status, 0,
      'the guard must stop: `test --rollback` from generation 2 of 1..4 picks generation 4');
    assert.match(mismatched.result.stdout, /current=2 highest=4/);
    assert.match(mismatched.result.stdout + mismatched.result.stderr, /当前不是最高代/);
  } finally {
    fs.rmSync(mismatched.profile, { recursive: true, force: true });
  }

  // Control: the same block on the highest generation passes and would allow `--rollback`.
  const aligned = nixGuardSandbox(4);
  try {
    assert.equal(aligned.result.status, 0, aligned.result.stderr);
    assert.match(aligned.result.stdout, /current=4 highest=4/);
  } finally {
    fs.rmSync(aligned.profile, { recursive: true, force: true });
  }
});

const dbAt = (home) => path.join(home, '.pi', 'knowledge', 'knowledge.db');
const backupsAt = (home) => fs.readdirSync(path.join(home, '.pi'))
  .filter((name) => name.startsWith('knowledge.pre-restore.'));

test('the rollback block swaps in a verified restore and keeps the old database', () => {
  const { root, home, result } = rollbackSandbox({});
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(dbAt(home)).subarray(0, 16).toString('binary'), SQLITE_HEADER,
      'the restored database must be the one the snapshot held');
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

test('an unverifiable snapshot aborts before the live database is moved', () => {
  // Three shapes the old gate let through, each of which used to exit 1 only after the swap:
  //   - the review's 15-byte fake header (`SQLite format 3`, no NUL, no page);
  //   - a 512-byte file whose 16th byte is wrong (looks like a database, SQLite says it is not);
  //   - a snapshot with no settings.json, and one whose settings.json holds another version.
  const scenarios = [
    ['a 15-byte fake database', { restoredDbHeader: 'SQLite format 3', restoredDbSize: 15 }],
    ['a 512-byte file with no NUL after the header', { restoredDbHeader: 'SQLite format 3 ' }],
    ['a snapshot without settings.json', { snapshotSettings: false }],
    ['a snapshot whose settings.json is another version',
      { snapshotSettings: JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }) }],
  ];
  for (const [name, options] of scenarios) {
    const { root, home, result } = rollbackSandbox(options);
    try {
      assert.notEqual(result.status, 0, name + ': the block must stop');
      assert.equal(fs.readFileSync(dbAt(home), 'utf8'), 'SQLite format 3 live\n',
        name + ': the live database must still be in place');
      assert.deepEqual(backupsAt(home), [], name + ': nothing may be moved before verification');
      assert.equal(fs.readFileSync(path.join(home, '.pi', 'agent', 'settings.json'), 'utf8'),
        JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }),
        name + ': the live settings.json must not be replaced');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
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
