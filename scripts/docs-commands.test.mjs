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
//      (restic writes RFC3339 with offsets, so `17:00:00+09:00` - which is 08:00Z - sorts after
//      `16:00:00Z` as a string while being eight hours older);
//   4. rules about pasted commands that a syntax check cannot see: one block never runs two
//      rollback mechanisms, a restore target is always a fresh `mktemp -d`, `--ready`'s exit
//      code is checked instead of ignored, a backup block never swallows its own failures, and
//      the vector-truncation gate canonicalises the path before matching it;
//   5. the rollback block's own gates: the restored database must be one SQLite opens (a file
//      with a correct 16-byte header and garbage after it is not), the snapshot's settings.json
//      must really pin 0.12.0 in `packages` (not in a `note`, not `0.12.0-beta.1`), and a failed
//      `cp` must not leave a swapped-in database behind.
//
// Inventory - `node --test scripts/docs-commands.test.mjs` prints the count; the number is not
// written here (a hand-maintained total claimed 8 while 9 cases existed).
// Nothing here needs the real Restic repository or root.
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
 * Fences may be indented: docs/pi-knowledge-validation.md puts three `bash` blocks inside numbered
 * list items, and the old `/^```/` scanner stepped over them without a word, so the "every bash
 * fence parses" claim covered 2 of the 5 blocks in that file (`grep -c '^```bash'` = 2,
 * `/^\s*```bash/` = 5).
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

/**
 * A block that runs a real backup but keeps going (and exits 0) when it fails.
 *
 * The review's negative case: `restic backup` exits 11, the block still prints the previous
 * `SNAP` value and exits 0; with no matching snapshot the python `assert` fails and the block
 * still exits 0. Checking `--ready` was not enough - the backup and the selection are the steps
 * that produce the data.
 */
function backupFailureProblem(text) {
  if (!/restic .*backup/.test(text)) return '';
  if (!/set -euo pipefail/.test(text)) {
    return 'runs `restic backup` without `set -euo pipefail`; a failed backup would not stop the block';
  }
  if (/SNAP=/.test(text) && !/: "\$\{SNAP:\?/.test(text)) {
    return 'selects $SNAP without a non-empty check; an empty ID would be printed like a good one';
  }
  return '';
}

test('a pasted block follows the safety rules: one rollback mechanism, checked exits, no self-copy', (t) => {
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
  assert.match(backupFailureProblem('REPO=/r\nrestic -r "$REPO" backup ~/.pi --tag t'),
    /set -euo pipefail/);
  assert.match(backupFailureProblem('set -euo pipefail\nrestic -r "$R" backup ~/.pi --tag t\nSNAP=$(x)\necho "$SNAP"'),
    /non-empty check/);
  assert.equal(backupFailureProblem('set -euo pipefail\nrestic -r "$R" backup ~/.pi --tag t\n'
    + 'SNAP=$(x)\n: "${SNAP:?none}"\necho "$SNAP"'), '');
  assert.match(configSyncProblem('SRC=~/.config/cortexkit/magic-context.jsonc\n'
    + 'cp -- "$SRC" ~/.pi/agent/magic-context-config/cortexkit/magic-context.jsonc'),
  /test -ef/);
  assert.equal(configSyncProblem('if [ "$SRC" -ef "$DST" ]; then :; else cp -- "$SRC" "$DST"; fi'), '');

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
      const backup = backupFailureProblem(fence.text);
      if (backup) problems.push(where + ' ' + backup);
      const sync = configSyncProblem(fence.text);
      if (sync) problems.push(where + ' ' + sync);
    }
  }
  assert.deepEqual(problems, []);

  // The `-ef` rule is not cosmetic: on this machine the two magic-context.jsonc paths are one
  // inode, and the documented `cp` answered `为同一文件` and exited 1. The scenario runs the real
  // block against a sandbox $HOME where they are hardlinks, then against two distinct files.
  mcConfigSyncChecks(t);
});

/**
 * A block that copies one of the two live config files over a path that may be the same file.
 *
 * On this machine `~/.config/cortexkit/magic-context.jsonc` and the repo copy share one inode
 * (`stat -L -c '%d:%i'` prints `66309:28578829` twice, `test -ef` is true), so the documented
 * `cp A B` answered `cp: '…' 与 '…' 为同一文件` and exited 1. The block has to compare first.
 */
function configSyncProblem(text) {
  if (!/magic-context\.jsonc/.test(text) || !/^\s*cp\b/m.test(text)) return '';
  if (/\[.*-ef.*\]/.test(text)) return '';
  return 'copies magic-context.jsonc without a `test -ef` check (the two paths can be one inode, and cp then exits 1)';
}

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

test('the single-path backup query in the knowledge doc also sorts by instant', () => {
  // The seventh review's input: `18:30+09:00` is 09:30Z and `13:40Z` is later, but as strings
  // `13:40Z` sorts first, so `rows[-1]` printed the OLDER snapshot (`old-zone`). The query is the
  // one after the backup step: it prints `short_id time` and has no `restore` in the fence.
  const fence = bashFences(path.join(DOCS, 'pi-knowledge-validation.md'))
    .find((entry) => entry.text.includes('snapshots --tag') && entry.text.includes('python3 -c')
      && !entry.text.includes('restore'));
  assert.ok(fence, 'no single-path snapshot query in docs/pi-knowledge-validation.md');
  const marker = "python3 -c '";
  const at = fence.text.indexOf(marker);
  const program = fence.text.slice(at + marker.length, at + marker.length + fence.text.slice(at + marker.length).indexOf("'"));

  const rows = [
    { short_id: '11111111', time: '2026-11-20T18:30:00+09:00', paths: ['/home/xy/.pi/knowledge'] },
    { short_id: '22222222', time: '2026-11-20T13:40:00Z', paths: ['/home/xy/.pi/knowledge'] },
  ];
  const picked = runSelection(program, rows);
  assert.equal(picked.status, 0, picked.stderr);
  assert.match(picked.stdout, /^22222222 2026-11-20T13:40:00Z$/m,
    'the later instant (13:40Z) must win, not the string-later 18:30+09:00');

  // Still fail-closed when no snapshot has that exact path.
  const missing = runSelection(program, [{ ...rows[0], paths: ['/elsewhere'] }]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no snapshot with exactly/);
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
 * A real, openable SQLite database with one table - what a restic snapshot of a live library
 * contains. The gates now ask SQLite, so a header-shaped fake cannot stand in for it.
 */
function realSqliteDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-rollback-db-'));
  const file = path.join(dir, 'knowledge.db');
  const created = spawnSync('python3', ['-c', [
    'import sqlite3, sys',
    'con = sqlite3.connect(sys.argv[1])',
    "con.execute('create table chunks(id integer primary key, body text)')",
    "con.execute(\"insert into chunks(body) values ('known answer')\")",
    'con.commit(); con.close()',
  ].join('\n'), file], { encoding: 'utf8' });
  if (created.status !== 0) {
    throw new Error('python3 could not build the fixture database: ' + (created.stderr || created.error));
  }
  const bytes = fs.readFileSync(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return bytes;
}

/**
 * The bytes the stub restore writes as knowledge.db.
 *
 * A real database starts with `SQLite format 3` plus a NUL; these buffers only look like one. The
 * scenarios steer the header and the size: the review's first fake was 15 bytes (the header
 * without the NUL, which a `head -c 15 | grep -q` gate accepted), the second was a full 512 bytes
 * with a correct 16-byte header and zeros after it - a header check passes, SQLite answers
 * "file is not a database" (or "database disk image is malformed") on the first query.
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
        + shQuote((options.dbBytes || restoredDbBytes(options)).toString('base64'))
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
  // Stub cp: the scenario can make the settings.json restore fail. The review's case: `cp -a`
  // returned 1 after both library moves, so the rollback exited 1 with the new library in place.
  fs.writeFileSync(path.join(bin, 'cp'), [
    '#!/usr/bin/env bash',
    'printf "%s\\n" "$*" >> "' + path.join(root, 'cp-log') + '"',
    'if [ "' + (options.failCp ? '1' : '0') + '" = "1" ]; then',
    '  echo "stub cp: refusing to write settings.json" >&2',
    '  exit 1',
    'fi',
    'exec "' + realCommand('cp') + '" "$@"',
  ].join('\n'));
  fs.chmodSync(path.join(bin, 'restic'), 0o755);
  fs.chmodSync(path.join(bin, 'mv'), 0o755);
  fs.chmodSync(path.join(bin, 'cp'), 0o755);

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
  if (currentGeneration !== null) {
    for (const generation of [1, 2, 3, 4]) {
      // Dangling links are enough: the block only reads link names (`readlink`, `ls -d`).
      fs.symlinkSync('/nix/store/fake-generation-' + generation,
        path.join(profile, 'system-' + generation + '-link'));
    }
    fs.symlinkSync(path.join(profile, 'system-' + currentGeneration + '-link'), path.join(profile, 'system'));
  }

  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md'))
    .find((entry) => entry.text.includes('current=$CUR highest=$TOP'));
  assert.ok(fence, 'no generation-comparison block in docs/pi-upgrade.md');
  const script = path.join(profile, 'guard.sh');
  fs.writeFileSync(script, fence.text.split('/nix/var/nix/profiles').join(profile) + '\n');
  const result = spawnSync('bash', [script], { encoding: 'utf8' });
  return { profile, result };
}

test('the nix generation guard fails when both generation queries return nothing', () => {
  // The review's case: no `system` link and no `system-N-link` at all (profile missing, `ls`
  // matching nothing, or permission denied). Both substitutions are empty, `case "$CUR$TOP" in
  // *[!0-9]*)` does not match the empty string, so the old block printed `current= highest=` and
  // exited 0 - the next line was `sudo nixos-rebuild test --rollback`.
  const { profile, result } = nixGuardSandbox(null);
  try {
    assert.notEqual(result.status, 0, 'an unreadable generation state must stop the block');
    assert.doesNotMatch(result.stdout, /current= highest=/,
      'the block must not print an empty comparison as if it had compared something');
    assert.match(result.stdout + result.stderr, /无法读出代际编号|无法从代际链接解析编号/);
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

/**
 * Run the post-`test --rollback` acceptance block against fake profile and /run trees.
 *
 * `nixos-rebuild test` activates a generation but leaves `/nix/var/nix/profiles/system` alone, so
 * the generation that is actually running is only visible in `/run/current-system`. The review's
 * point: an acceptance step that reads the system profile cannot tell whether the rollback
 * happened at all.
 */
function nixAcceptanceSandbox({ current, active }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nix-accept-'));
  const profile = path.join(root, 'profiles');
  const store = path.join(root, 'store');
  fs.mkdirSync(profile, { recursive: true });
  for (const generation of [1, 2, 3, 4]) {
    // Real directories: `readlink -f` has to resolve them, unlike the guard's name-only links.
    fs.mkdirSync(path.join(store, 'generation-' + generation), { recursive: true });
    fs.symlinkSync(path.join(store, 'generation-' + generation),
      path.join(profile, 'system-' + generation + '-link'));
  }
  fs.symlinkSync(path.join(profile, 'system-' + current + '-link'), path.join(profile, 'system'));
  fs.mkdirSync(path.join(root, 'run'), { recursive: true });
  fs.symlinkSync(path.join(store, 'generation-' + active), path.join(root, 'run', 'current-system'));

  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md'))
    .find((entry) => entry.text.includes('/run/current-system'));
  assert.ok(fence, 'no post-`test --rollback` generation check in docs/pi-upgrade.md');
  const script = path.join(root, 'accept.sh');
  fs.writeFileSync(script, fence.text
    .split('/nix/var/nix/profiles').join(profile)
    .split('/run/current-system').join(path.join(root, 'run', 'current-system')) + '\n');
  const result = spawnSync('bash', [script], { encoding: 'utf8' });
  return { root, result, store };
}

test('the acceptance step reads the running system, not the system profile', () => {
  // `test --rollback` from generation 4 activates generation 3 and leaves profile -> 4.
  const active = nixAcceptanceSandbox({ current: 4, active: 3 });
  try {
    assert.equal(active.result.status, 0, active.result.stderr);
    assert.match(active.result.stdout, /active=.*generation-3/);
  } finally {
    fs.rmSync(active.root, { recursive: true, force: true });
  }

  // Negative control: the profile still says 4 and `/run/current-system` is still 4, i.e. the
  // test activation did not happen. A profile-only check would have "passed" here.
  const stale = nixAcceptanceSandbox({ current: 4, active: 4 });
  try {
    assert.notEqual(stale.result.status, 0, 'the acceptance step must notice nothing was activated');
    assert.match(stale.result.stdout + stale.result.stderr, /激活的不是上一代/);
  } finally {
    fs.rmSync(stale.root, { recursive: true, force: true });
  }
});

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
  const bytes = realSqliteDb();
  const { root, home, result } = rollbackSandbox({ dbBytes: bytes });
  try {
    assert.equal(result.status, 0, result.stderr);
    assert.ok(fs.readFileSync(dbAt(home)).equals(bytes),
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
  // Shapes the old gate let through, each of which used to exit 1 only after the swap:
  //   - the review's 15-byte fake header (`SQLite format 3`, no NUL, no page);
  //   - a 512-byte file whose 16th byte is wrong (looks like a database, SQLite says it is not);
  //   - a 512-byte file with the RIGHT header and garbage after it (header check passes, SQLite
  //     refuses to open it);
  //   - a snapshot with no settings.json, with the version only in a `note`, with `0.12.0-beta.1`,
  //     and with another version.
  const scenarios = [
    ['a 15-byte fake database', { restoredDbHeader: 'SQLite format 3', restoredDbSize: 15 }],
    ['a 512-byte file with no NUL after the header', { restoredDbHeader: 'SQLite format 3 ' }],
    // The seventh review's file: 512 bytes, the correct 16-byte header, zeros after it. Every
    // header check passes; SQLite answers `file is not a database` / `database disk image is
    // malformed` and the old block still ran both `mv`s and the `cp` and exited 0.
    ['a 512-byte fake with a correct 16-byte header', { dbBytes: restoredDbBytes({}) }],
    ['a snapshot without settings.json', { snapshotSettings: false }],
    // A version string that is only mentioned in a `note` field used to satisfy the `grep -F`.
    ['settings.json that only mentions the version in a note', {
      dbBytes: realSqliteDb(),
      snapshotSettings: JSON.stringify({ note: 'npm:pi-knowledge@0.12.0', packages: ['npm:pi-knowledge@0.15.0'] }),
    }],
    // `grep -F 'npm:pi-knowledge@0.12.0'` also matches this longer prerelease string.
    ['settings.json pinned to 0.12.0-beta.1', {
      dbBytes: realSqliteDb(),
      snapshotSettings: JSON.stringify({ packages: ['npm:pi-knowledge@0.12.0-beta.1'] }),
    }],
    ['a snapshot whose settings.json is another version',
      { dbBytes: realSqliteDb(), snapshotSettings: JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }) }],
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

test('a failed settings restore puts the old database back too', () => {
  // The seventh review's case: `cp -a` of settings.json returned 1. The old block had already run
  // both library `mv`s, so it exited 1 with the new library live and the old one parked; nothing
  // put the old database back.
  const { root, home, result } = rollbackSandbox({ dbBytes: realSqliteDb(), failCp: true });
  try {
    assert.notEqual(result.status, 0, 'a failed settings restore is an error');
    assert.equal(fs.readFileSync(dbAt(home), 'utf8'), 'SQLite format 3 live\n',
      'the old database must be back in place, not the restored one');
    assert.deepEqual(backupsAt(home), [], 'no half-swap may be left in the backup name');
    const parked = fs.readdirSync(path.join(home, '.pi')).filter((name) => name.startsWith('knowledge.failed-restore.'));
    assert.equal(parked.length, 1, 'the restored library is kept for inspection, not deleted');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/**
 * The `-ef` rule as an executable check.
 *
 * On this machine `~/.config/cortexkit/magic-context.jsonc` and the repo copy are the same inode
 * (`stat -L -c '%d:%i'` prints `66309:28578829` twice, `test -ef` is true), so the documented
 * `cp A B` answered `cp: '…' 与 '…' 为同一文件` and exited 1. This runs the real block in a
 * sandbox $HOME where the two paths are hardlinks, then with two distinct files so the guard is
 * not simply skipping the copy. Called from the paste-rule test above.
 */
function mcConfigSyncChecks(t) {
  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md'))
    .find((entry) => entry.text.includes('SRC=~/.config/cortexkit/magic-context.jsonc'));
  assert.ok(fence, 'no magic-context config sync block in docs/pi-upgrade.md');
  assert.match(fence.text, /-ef/, 'the block must compare the two paths before copying');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-mc-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const src = path.join(home, '.config', 'cortexkit', 'magic-context.jsonc');
  const dst = path.join(home, '.pi', 'agent', 'magic-context-config', 'cortexkit', 'magic-context.jsonc');
  fs.mkdirSync(path.dirname(src), { recursive: true });
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(src, '{ "live": true }\n');
  fs.linkSync(src, dst);            // the real layout: one inode, two names
  spawnSync('git', ['init', '-q', path.join(home, '.pi', 'agent')], { encoding: 'utf8' });

  const script = path.join(root, 'sync.sh');
  fs.writeFileSync(script, fence.text + '\n');
  const run = () => spawnSync('bash', [script], { encoding: 'utf8', env: { ...process.env, HOME: home } });

  const same = run();
  assert.equal(same.status, 0, same.stderr + same.stdout);
  assert.match(same.stdout, /是同一个文件/);
  assert.doesNotMatch(same.stderr, /same file|为同一文件/);
  assert.equal(fs.readFileSync(dst, 'utf8'), '{ "live": true }\n');

  // Control: two distinct files are really synced, so the guard is not just skipping the copy.
  fs.unlinkSync(dst);
  fs.writeFileSync(dst, '{ "stale": true }\n');
  const synced = run();
  assert.equal(synced.status, 0, synced.stderr + synced.stdout);
  assert.equal(fs.readFileSync(dst, 'utf8'), '{ "live": true }\n');
}

test('the vector-truncation gate resolves the path before it matches /tmp/kb-probe-*', (t) => {
  // The review's bypass: `/tmp/kb-probe-x/../../home/xy/.pi/knowledge` passes a textual prefix
  // check and resolves into the production library. A recording `truncate` stub shows whether the
  // block reached the point of truncating anything.
  const fence = bashFences(path.join(DOCS, 'pi-knowledge-validation.md'))
    .find((entry) => entry.text.includes('truncate -s') && entry.text.includes('PI_KNOWLEDGE_DIR'));
  assert.ok(fence, 'no vector-truncation block in docs/pi-knowledge-validation.md');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-truncate-'));
  const probeTag = 'kb-probe-' + process.pid;
  const probeRoot = path.join('/tmp', probeTag);
  t.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(probeRoot, { recursive: true, force: true });
  });
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const log = path.join(root, 'truncate.log');
  fs.writeFileSync(path.join(bin, 'truncate'),
    '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "' + log + '"\nexit 0\n');
  fs.chmodSync(path.join(bin, 'truncate'), 0o755);

  // A library outside /tmp/kb-probe-* holding one vector file - the thing the gate protects.
  const outside = path.join(root, 'outside', 'knowledge');
  fs.mkdirSync(path.join(outside, 'vectors'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'vectors', 'prod.bin'), Buffer.alloc(64));
  // And a legitimate isolated library.
  const isolated = path.join(probeRoot, 'knowledge');
  fs.mkdirSync(path.join(isolated, 'vectors'), { recursive: true });
  fs.writeFileSync(path.join(isolated, 'vectors', 'x.bin'), Buffer.alloc(64));

  const runFence = (dir) => {
    if (fs.existsSync(log)) fs.rmSync(log);
    const script = path.join(root, 'truncate.sh');
    fs.writeFileSync(script, fence.text + '\n');
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { PATH: bin + ':' + process.env.PATH, HOME: root, PI_KNOWLEDGE_DIR: dir },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '',
    };
  };

  // `/tmp/kb-probe-<pid>` -> `/` -> back down into the library that is not a probe library.
  const traversal = '/tmp/' + probeTag + '/' + '../'.repeat(2) + path.relative('/', outside);
  assert.equal(path.resolve(traversal), outside, 'the traversal must reach the outside library');
  const refused = runFence(traversal);
  assert.notEqual(refused.status, 0, 'the traversal must be refused');
  assert.match(refused.stderr, /refusing/);
  assert.equal(refused.calls, '', 'nothing may be truncated outside the isolated library');

  const direct = runFence(outside);
  assert.notEqual(direct.status, 0, 'a library outside /tmp/kb-probe-* must be refused');
  assert.equal(direct.calls, '');

  // Control: a real isolated library still works, so the gate is not refusing everything.
  const allowed = runFence(isolated);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.calls, /-s 32 .*vectors\/x\.bin$/);
});
