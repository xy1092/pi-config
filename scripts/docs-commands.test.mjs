// The docs' bash blocks are instructions, not illustration: an operator pastes them. Three
// review rounds in a row found blocks that could not run at all (`git checkout -- <file>`,
// `git revert <SHA>`, `truncate -s 50% <file>` - the angle brackets are shell redirections, so
// `bash -n` exits 2), and a rollback block that could delete the production database before it
// proved the restore worked. Both classes are checkable, so they are checked here:
//
//   1. every ```bash fence in docs/ and AGENTS.md parses (`bash -n`) - including the fences
//      indented inside numbered lists, which a `^```` scanner silently skipped;
//   2. the pi-knowledge backup block proves THIS run wrote a snapshot (the ID comes from the
//      backup's own `--json` summary; a failed backup printed a stale `preexisting` ID and exited
//      0), and the pi-knowledge rollback block, run against a sandboxed $HOME and stub
//      `restic`/`mv`/`cp`, never touches the live database when the restore is bad, puts the old
//      one back when the swap fails halfway, and never leaves a half-written settings.json;
//   3. both rollback blocks require the successful backup's recorded ID, then verify its exact
//      path set, host and tag. They never reselect by time: an incomplete exit-3 snapshot or an
//      older backup with a future clock must not replace the confirmed rollback point;
//   4. rules about pasted commands that a syntax check cannot see: one block never runs two
//      rollback mechanisms, a restore target is always a fresh `mktemp -d`, `--ready`'s exit
//      code is checked instead of ignored, a backup block never swallows its own failures, and
//      the vector-truncation gate canonicalises the library root AND the vector file;
//   5. the rollback block's own gates: the restored database must be one SQLite opens and that
//      has the three pi-knowledge tables (a plain library with one `documents` table is not a
//      rollback point), the snapshot's settings.json must pin pi-knowledge EXACTLY once at 0.12.0
//      in `packages` (not in a `note`, not `0.12.0-beta.1`, not alongside 0.15.0), and a failed
//      `cp` must not leave a swapped-in database or a truncated config behind;
//   6. the acceptance entry point refuses `--test-name-pattern`/`--test-skip-pattern`/`--test-only`:
//      with a pattern that matches nothing Node reports each FILE as one passing case, so
//      `bash scripts/run-tests.sh` printed `8/8` and exited 0 after running zero cases.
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
  for (const name of ['pi-upgrade.md', 'pi-knowledge-validation.md']) {
    const file = path.join(DOCS, name);
    const rendered = spawnSync('python3', ['-c', [
      'import mistune,json,sys',
      'ast=mistune.create_markdown(renderer="ast")(open(sys.argv[1]).read())',
      'def walk(rows):',
      '    for row in rows:',
      '        if row["type"]=="block_code" and row.get("attrs",{}).get("info")=="bash": yield row["raw"]',
      '        yield from walk(row.get("children",[]))',
      'print(json.dumps(list(walk(ast))))',
    ].join('\n'), file], { encoding: 'utf8', timeout: 10000 });
    assert.equal(rendered.status, 0, rendered.stderr);
    const blocks = JSON.parse(rendered.stdout);
    assert.equal(blocks.length, bashFences(file).length, name + ': every source fence must render');
    for (const block of blocks) {
      assert.equal(syntaxError(block), '', name + ': rendered bash must parse');
      assert.doesNotMatch(block, /<<[\s'"\w]*PY|python3 -c/, 'Python belongs in a separate script/fence');
      assert.doesNotMatch(block, /^\s*(?:if\b|case\b|test\s)/m, 'gate decisions belong in pi-upgrade-gates.py');
      assert.doesNotMatch(block, /pi-upgrade-gates\.py[^\n]*\\\s*$/m, 'gate invocations must fit on one line');
    }
  }
});

test('doctor archives retain distinct reports even when run in the same second', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-archive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'tmp'));
  fs.writeFileSync(path.join(root, 'node'), '#!/usr/bin/env bash\nprintf \'{"report":true}\\n\'\n', { mode: 0o755 });
  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md'))[0].text;
  const snippet = fence.split('\n').filter(line => line.includes('pi-upgrade-gates.py doctor-report')).join('\n');
  assert.ok(snippet, 'report archival must use the shared gate');
  const env = { ...process.env, HOME: root, PATH: root + ':' + process.env.PATH };
  const first = spawnSync('bash', ['-euc', snippet], { encoding: 'utf8', timeout: 10000, env });
  assert.equal(first.status, 0, first.stderr);
  const original = fs.readdirSync(path.join(root, 'tmp'));
  assert.equal(original.length, 1);
  const bytes = fs.readFileSync(path.join(root, 'tmp', original[0]));
  const second = spawnSync('bash', ['-euc', snippet], { encoding: 'utf8', timeout: 10000, env });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readdirSync(path.join(root, 'tmp')).length, 2);
  assert.deepEqual(fs.readFileSync(path.join(root, 'tmp', original[0])), bytes);
  for (const body of ['exit 7', 'exit 0']) {
    fs.writeFileSync(path.join(root, 'node'), '#!/usr/bin/env bash\n' + body + '\n', { mode: 0o755 });
    const failed = spawnSync('bash', ['-c', snippet], { encoding: 'utf8', timeout: 10000, env });
    assert.notEqual(failed.status, 0, 'failed or empty doctor output must fail');
    assert.doesNotMatch(failed.stdout, /体检报告/);
  }
});

test('knowledge production startup clears every installed directory override', () => {
  const fence = bashFences(path.join(DOCS, 'pi-knowledge-validation.md')).find(x => x.text.includes('unset PI_KNOWLEDGE_DIR'));
  assert.ok(fence);
  const result = spawnSync('bash', ['-euc', fence.text], { encoding: 'utf8', timeout: 10000,
    env: { ...process.env, PI_KNOWLEDGE_DIR: '/isolated', OMP_KNOWLEDGE_DIR: '/also-isolated',
      PI_CODING_AGENT_DIR: '/other-agent', OMP_CODING_AGENT_DIR: '/another-agent' } });
  assert.equal(result.status, 0, result.stderr);
});

/** Test files the repo tracks, relative to the agent dir. */
function trackedTestFiles() {
  const result = spawnSync('git', ['-C', AGENT, 'ls-files', '--', '*.test.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, 'git ls-files failed: ' + result.stderr);
  return result.stdout.split('\n').map((line) => line.trim()).filter(Boolean).sort();
}

test('the acceptance entry point refuses a flag that hides test cases', () => {
  // The eighth review's C13: `NODE_OPTIONS=--test-name-pattern=review-probe-no-match bash
  // scripts/run-tests.sh` printed `8/8` and exited 0. Those eight were FILE-level results - with a
  // pattern that matches nothing Node reports each file as one passing case - so the run reported
  // a green suite that had executed none of the declared cases. The runner now rejects the filter
  // flags (from the environment or from its own arguments) before starting node.
  const runner = path.join(AGENT, 'scripts', 'run-tests.sh');
  for (const [where, args, env] of [
    ['NODE_TEST_CONTEXT', [], { NODE_TEST_CONTEXT: '1' }],
    ['NODE_TEST_CONTEXT', [], { NODE_TEST_CONTEXT: 'child-v8' }],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '--test-name-pattern=review-probe-no-match' }],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '--test-only' }],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '"--test-name-pattern=review-no-match"' }],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '"--test-only"' }],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '"--test-name""-pattern=review-no-match"' }],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '--test-name"-pattern=review-no-match"' }],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '"--test-shard=100/100"' }],
    ['arguments', ['--test-shard=100/100'], {}],
    ['arguments', ['--test-shard', '100/100'], {}],
    ['arguments', ['--test-name-pattern=review-probe-no-match'], {}],
    ['arguments', ['--test-only'], {}],
    ['arguments', ['--test-skip-pattern=review'], {}],
    ['arguments', ['--experimental-test-tag-filter=independent-tag-matches-nothing'], {}],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '"--experimental-test-tag-filter=independent-tag-matches-nothing"' }],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '--experimental-test-tag"-filter=independent-tag-matches-nothing"' }],
    ['arguments', ['--help'], {}],
    ['arguments', ['--version'], {}],
    ['arguments', ['-h'], {}],
    ['arguments', ['-v'], {}],
    ['arguments', ['--eval=process.exit(0)'], {}],
    ['NODE_OPTIONS', [], { NODE_OPTIONS: '--require=./unknown.js' }],
  ]) {
    const result = spawnSync('bash', [runner, ...args], {
      encoding: 'utf8', timeout: 60000, env: { ...process.env, NODE_TEST_CONTEXT: '', ...env },
    });
    assert.equal(result.status, 2,
      'a filter from ' + where + ' must be refused: ' + result.stdout + result.stderr);
    assert.match(result.stderr, /hides test cases/, where + ' ' + result.stderr);
    assert.doesNotMatch(result.stdout, /tracked test file/, 'no test file may be started');
  }

  // Control: without a filter the script still hands the tracked list to node --test, so the
  // refusal above is not a script that refuses everything.
  const text = fs.readFileSync(runner, 'utf8');
  assert.match(text, /node --test "\$@" "\$\{files\[@\]\}"/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-zero-'));
  try {
    for (const output of ['', '# tests 0', 'ℹ tests 0']) {
      fs.writeFileSync(path.join(root, 'node'), '#!/usr/bin/env bash\nprintf "%s\\n" ' + shQuote(output) + '\n', { mode: 0o755 });
      const zero = spawnSync('bash', [runner], { encoding: 'utf8', timeout: 10000,
        env: { ...process.env, NODE_TEST_CONTEXT: '', NODE_OPTIONS: '', PATH: root + ':' + process.env.PATH } });
      assert.notEqual(zero.status, 0, 'zero-case output must fail: ' + JSON.stringify(output));
      assert.match(zero.stderr, /zero-case/);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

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
  assert.match(runner, /node --test/, 'run-tests.sh must hand the list to node --test');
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

/**
 * The rollback metadata verifier: the python3 -c program of the restore fence.
 * Its argv is host, tag, recorded successful ID, and the exact expected path set.
 * The snapshot list is already restricted to that ID by restic; there is no history fallback.
 */
const GATES = path.join(AGENT, 'scripts/pi-upgrade-gates.py');

function installGates(home) {
  const scripts = path.join(home, '.pi/agent/scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.symlinkSync(GATES, path.join(scripts, 'pi-upgrade-gates.py'));
}

function selectionProgram(file) {
  const fence = bashFences(file).find((entry) => /pi-upgrade-gates\.py (snapshot|restore-knowledge)/.test(entry.text));
  assert.ok(fence, 'no snapshot-validation fence in ' + file);
  return 'import runpy,sys\nsys.argv = [' + JSON.stringify(GATES)
    + ', "snapshot-metadata", *sys.argv[1:]]\nrunpy.run_path(sys.argv[0], run_name="__main__")';
}

const runSelection = (program, rows, args = [], optimize = '0') => spawnSync('python3', ['-c', program, ...args], {
  input: JSON.stringify(rows), encoding: 'utf8', timeout: 10000,
  env: { ...process.env, PYTHONOPTIMIZE: optimize },
});

const HOST = os.hostname();
const PAIR = ['/home/xy/.pi/knowledge', '/home/xy/.pi/agent/settings.json'];
const UPGRADE_PAIR = ['/home/xy/.pi/agent', '/home/xy/.config/cortexkit'];

/**
 * Run the knowledge doc's backup fence against a stub `restic`.
 *
 * The fence is the one that backs up with `--json` and reads `message_type == "summary"`; each
 * scenario steers whether the backup reports a summary, whether it fails, and what the
 * single-snapshot verification prints. `HOME` is a sandbox, so `~/.pi/knowledge` resolves there.
 */
function backupSandbox(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-backup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(path.join(home, '.pi', 'knowledge'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'knowledge', 'knowledge.db'), options.dbBytes || realSqliteDb());
  if (options.vectorBytes) {
    fs.mkdirSync(path.join(home, '.pi/knowledge/vectors'), { recursive: true });
    fs.writeFileSync(path.join(home, '.pi/knowledge/vectors/kb.bin'), options.vectorBytes);
  }
  fs.mkdirSync(path.join(home, '.config', 'cortexkit'), { recursive: true });
  fs.writeFileSync(path.join(home, '.config/cortexkit/magic-context.jsonc'), '{}');
  if (options.missingConfig) fs.rmSync(path.join(home, '.config/cortexkit/magic-context.jsonc'));
  installGates(home);
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'settings.json'), JSON.stringify({ packages: ['npm:pi-knowledge@0.12.0'] }));
  fs.writeFileSync(path.join(home, '.pi/agent/AGENTS.md'), 'fixture agents');
  fs.mkdirSync(path.join(home, '.pi/agent/magic-context-storage'));
  fs.writeFileSync(path.join(home, '.pi/agent/magic-context-storage/state.sqlite'), 'state');
  if (options.missingSource) fs.rmSync(path.join(home, '.config', 'cortexkit'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(home, '.pi', 'agent', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'scripts', 'backup-restic.sh'),
    '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  const summary = options.summary === undefined
    ? JSON.stringify({ message_type: 'summary', files_new: 1, snapshot_id: 'a1b2c3d4e5f60718' })
    : options.summary;
  const row = options.document === 'pi-upgrade.md'
    ? HOST + ' pre-upgrade /home/xy/.pi/agent /home/xy/.config/cortexkit'
    : options.snapshotHost
    ? options.snapshotHost + '  pre-knowledge-upgrade  ' + path.join(home, '.pi', 'knowledge')
    : HOST + '  pre-knowledge-upgrade  ' + path.join(home, '.pi', 'knowledge')
      + '  ' + path.join(home, '.pi', 'agent', 'settings.json');

  fs.writeFileSync(path.join(bin, 'restic'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'case "$*" in',
    '  *--ready*) exit 0 ;;',
    '  *" backup "*)',
    options.backupExit
      ? (options.emitSummaryOnFailure ? "    printf '%s\\n' " + shQuote(summary) + '\n' : '')
        + '    echo "stub restic: backup failed" >&2\n    exit ' + options.backupExit
      : '    :',
    summary === null ? '' : "    printf '%s\\n' " + shQuote(summary),
    '    ;;',
    '  *ls*--json*)',
    '    python3 -c ' + shQuote('import os,json; home=os.environ["HOME"]; '
      + 'files=[os.path.join(root,n) for root,dirs,names in os.walk(home) for n in names]; '
      + 'print("\\n".join(json.dumps({"type":"file","path":p}) for p in files if '
      + (options.missingSnapshotVector ? 'not p.endswith("/vectors/kb.bin")' : 'True') + '))'),
    '    ;;',
    '  *restore*)',
    '    target="${@: -1}"; mkdir -p "$target$HOME"',
    '    cp -a "$HOME/.pi" "$target$HOME/.pi"',
    '    cp -a "$HOME/.config" "$target$HOME/.config"',
    '    ;;',
    '  *snapshots*--json*)',
    '    printf "%s\\n" ' + shQuote(JSON.stringify([{ id: 'a1b2c3d4e5f60718',
      hostname: options.snapshotHost || HOST,
      paths: options.postPaths || (options.document === 'pi-upgrade.md'
        ? [path.join(home, '.pi/agent'), path.join(home, '.config/cortexkit')]
        : [path.join(home, '.pi/knowledge'), path.join(home, '.pi/agent/settings.json')]),
      tags: [options.document === 'pi-upgrade.md' ? 'pre-upgrade' : 'pre-knowledge-upgrade'] }])),
    '    ;;',
    '  *snapshots*)',
    '    printf "%s\\n" ' + shQuote(row),
    '    ;;',
    '  *) exit 2 ;;',
    'esac',
  ].filter(Boolean).join('\n'));
  fs.chmodSync(path.join(bin, 'restic'), 0o755);

  const fence = bashFences(path.join(DOCS, options.document || 'pi-knowledge-validation.md'))
    .find((entry) => entry.text.includes('pi-upgrade-gates.py backup'));
  assert.ok(fence, 'no backup fence in docs/pi-knowledge-validation.md');
  const script = path.join(root, 'backup.sh');
  fs.writeFileSync(script, fence.text + '\n');
  const result = spawnSync('bash', [script], {
    encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, HOME: home },
  });
  return { root, home, result, fence };
}

test('the backup block proves THIS run wrote a snapshot, not that one exists', (t) => {
  // The eighth review's false positive: `restic backup` exited 11, the block still asked "is there
  // a snapshot with this tag?" and printed the ID of the snapshot the previous round had written
  // (`preexisting`), exiting 0. The ID now comes from the backup's own `--json` summary.
  const happy = backupSandbox(t);
  assert.equal(happy.result.status, 0, happy.result.stderr);
  assert.match(happy.result.stdout, /a1b2c3d4e5f60718/, 'the ID of this backup is printed');
  assert.match(happy.result.stdout, /已落盘/);

  // 1) the backup fails: nothing is printed as if it had worked.
  const failed = backupSandbox(t, { backupExit: 11 });
  assert.notEqual(failed.result.status, 0, 'a failed backup must stop the block');
  assert.doesNotMatch(failed.result.stdout, /已落盘|a1b2c3d4e5f60718/,
    'the block must not print an ID after a failed backup');

  // 2) the backup exits 0 but reports no summary/snapshot_id: still not a success.
  const noSummary = backupSandbox(t, { summary: null });
  assert.notEqual(noSummary.result.status, 0);
  assert.match(noSummary.result.stderr + noSummary.result.stdout, /summary|snapshot_id/);

  // 3) the ID exists, but the snapshot it names belongs to another host: the post-check refuses
  //    it (the selectors filter by hostname for the same reason).
  const foreign = backupSandbox(t, { snapshotHost: 'other-machine' });
  assert.notEqual(foreign.result.status, 0, 'a foreign snapshot must not be accepted as this run');
  assert.doesNotMatch(foreign.result.stdout, /已落盘/);

  // The rules the block needs, checked on the fence itself so a rewrite cannot drop them.
  assert.match(happy.fence.text, /backup --repo .* --profile knowledge/);
  assert.match(happy.fence.text, /\|\| exit/, 'a failed helper must stop publication');
});

test('snapshot validation requires the recorded ID, exact paths, host and tag', () => {
  for (const file of ['pi-knowledge-validation.md', 'pi-upgrade.md']) {
    const program = selectionProgram(path.join(DOCS, file));
    const paths = file === 'pi-upgrade.md' ? UPGRADE_PAIR : PAIR;
    const tag = file === 'pi-upgrade.md' ? 'pre-upgrade' : 'pre-knowledge-upgrade';
    const row = { id: 'aaaaaaaa', hostname: HOST, paths, tags: [tag] };
    const args = [HOST, tag, row.id, ...paths];
    const good = runSelection(program, [row], args);
    assert.equal(good.status, 0, good.stderr);
    assert.equal(good.stdout.trim(), row.id);
    for (const rows of [[], [row, row], [{ ...row, id: 'bbbbbbbb' }],
      [{ ...row, hostname: 'other' }], [{ ...row, paths: [...paths, '/extra'] }],
      [{ ...row, paths: paths.slice(1) }], [{ ...row, tags: [] }]]) {
      for (const optimize of ['0', '1']) {
        const bad = runSelection(program, rows, args, optimize);
        assert.notEqual(bad.status, 0, file + ': ' + bad.stdout);
      }
    }
    for (const selected of ['latest', '', 'tag:pre-upgrade']) {
      assert.notEqual(runSelection(program, [row], [HOST, tag, selected, ...paths], '1').status, 0);
    }
  }

});

test('both rollback blocks stop before querying restic when the successful ID is absent', () => {
  for (const file of ['pi-knowledge-validation.md', 'pi-upgrade.md']) {
    const fence = bashFences(path.join(DOCS, file)).find((x) => /pi-upgrade-gates\.py (snapshot|restore-knowledge)/.test(x.text));
    const env = { ...process.env }; delete env.SNAP;
    const r = spawnSync('bash', ['-c', 'restic() { echo UNEXPECTED_RESTIC; return 0; };\n' + fence.text],
      { encoding: 'utf8', timeout: 10000, env });
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout, /UNEXPECTED_RESTIC/);
    assert.match(r.stderr, /成功.*ID/);
    assert.doesNotMatch(fence.text, /SNAP=|snapshots --tag|rows.sort/);
  }
});

test('rollback validation preserves this backup ID when an older snapshot has a future time', () => {
  for (const document of ['pi-upgrade.md', 'pi-knowledge-validation.md']) {
    const upgrade = document === 'pi-upgrade.md';
    const tag = upgrade ? 'pre-upgrade' : 'pre-knowledge-upgrade';
    const paths = upgrade ? UPGRADE_PAIR : PAIR;
    const current = { id: 'aaaaaaaa', hostname: HOST, paths, tags: [tag], time: '2026-11-21T00:00:00Z' };
    const future = { ...current, id: 'bbbbbbbb', time: '2037-01-01T00:00:00Z' };
    const result = runSelection(selectionProgram(path.join(DOCS, document)), [current], [HOST, tag, current.id, ...paths]);
    assert.equal(result.status, 0, document + ': ' + result.stderr);
    assert.equal(result.stdout.trim(), current.id);
    const wrong = runSelection(selectionProgram(path.join(DOCS, document)), [future], [HOST, tag, current.id, ...paths]);
    assert.notEqual(wrong.status, 0);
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
 * A real, openable SQLite database that looks like a pi-knowledge library.
 *
 * The three tables are the ones 0.12.0's own `SCHEMA_SQL` creates
 * (`npm/node_modules/pi-knowledge/dist/src/storage/sqlite.js:8-46`): `schema_version`,
 * `knowledge_bases` and `chunks`. The gate now requires them, because a plain SQLite file with a
 * single `documents` table also passed the old "at least one table" check while the real library
 * had more - and a library without those tables is not a rollback point.
 */
function realSqliteDb(statements) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-rollback-db-'));
  const file = path.join(dir, 'knowledge.db');
  const schemaSource = fs.readFileSync(path.join(AGENT, 'npm/node_modules/pi-knowledge/dist/src/storage/sqlite.js'), 'utf8');
  const schema = /const SCHEMA_SQL = `([\s\S]*?)`;/.exec(schemaSource)[1];
  const program = statements || [
    'con.executescript(' + JSON.stringify(schema) + ')',
    'con.execute("insert into schema_version(version) values (5)")',
  ];
  const created = spawnSync('python3', ['-c', [
    'import sqlite3, sys',
    'con = sqlite3.connect(sys.argv[1])',
    ...program,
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
const LIVE_DB = realSqliteDb();

function rollbackSandbox(options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-rollback-'));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(path.join(home, '.pi', 'agent'), { recursive: true });
  installGates(home);
  fs.mkdirSync(bin, { recursive: true });
  if (options.backupCollision) {
    const occupied = path.join(home, '.pi', 'agent', 'settings.json.pre-restore.collision');
    if (options.backupCollision === 'symlink') fs.symlinkSync(path.join(root, 'missing'), occupied);
    else fs.writeFileSync(occupied, 'existing backup');
    fs.writeFileSync(path.join(bin, 'date'), '#!/usr/bin/env bash\necho collision\n', { mode: 0o755 });
  }

  // The live database and the upgraded settings.json the fence has to replace.
  fs.mkdirSync(path.join(home, '.pi', 'knowledge'), { recursive: true });
  fs.writeFileSync(path.join(home, '.pi', 'knowledge', 'knowledge.db'), options.liveDb || LIVE_DB);
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'settings.json'),
    JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }));

  const restoredSettings = options.snapshotSettings === undefined
    ? JSON.stringify({ packages: ['npm:pi-knowledge@0.12.0'] })
    : options.snapshotSettings;

  // Stub restic: `snapshots --tag … --json` lists one snapshot of the pair; `snapshots ID`
  // prints its metadata (with a Host column, like restic 0.18.1); `restore` writes the tree the
  // snapshot would restore - or, when the scenario says the snapshot has no database/settings
  // file, only the other half. The hostname is the real one: the fence compares it against
  // `$(hostname)`, and a scenario can ask for a snapshot recorded on another machine instead.
  const snapshotHost = options.snapshotHost === undefined ? HOST : options.snapshotHost;
  fs.writeFileSync(path.join(bin, 'restic'), [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'case "$*" in',
    '  *ls*--json*)',
    '    printf "%s\\n" ' + ['/home/xy/.pi/knowledge/knowledge.db', '/home/xy/.pi/agent/settings.json', '/home/xy/.pi/knowledge/vectors/kb.bin']
      .map(p => shQuote(JSON.stringify({ type: 'file', path: p }))).join(' '),
    '    ;;',
    '  *snapshots*--json*)',
    "    printf '%s' '" + JSON.stringify([{ id: 'abc12345', short_id: 'abc12345', time: '2026-11-20T10:00:00Z',
      hostname: snapshotHost, paths: PAIR, tags: ['pre-knowledge-upgrade'] }]) + "'",
    '    ;;',
    '  *snapshots*)',
    '    printf "%s\\n" ' + shQuote('abc12345  ' + snapshotHost
      + '  pre-knowledge-upgrade  /home/xy/.pi/knowledge  /home/xy/.pi/agent/settings.json'),
    '    ;;',
    '  *restore*)',
    '    target="${@: -1}"',
    '    mkdir -p "$target/home/xy/.pi/agent"',
    options.snapshotSettings === false
      ? '    :'
      : '    printf %s ' + shQuote(Buffer.from(restoredSettings, 'utf8').toString('base64'))
        + ' | base64 -d > "$target/home/xy/.pi/agent/settings.json"',
    options.snapshotSettingsLink
      ? '    mv "$target/home/xy/.pi/agent/settings.json" ' + shQuote(path.join(root, 'outside.json'))
        + '\n    ln -s ' + shQuote(path.join(root, 'outside.json')) + ' "$target/home/xy/.pi/agent/settings.json"'
      : '    :',
    options.snapshotHasDb === false
      ? '    mkdir -p "$target/home/xy/.pi/knowledge"'
      : '    mkdir -p "$target/home/xy/.pi/knowledge"\n    printf %s '
        + shQuote((options.dbBytes || restoredDbBytes(options)).toString('base64'))
        + ' | base64 -d > "$target/home/xy/.pi/knowledge/knowledge.db"',
    options.vectorBytes ? '    mkdir -p "$target/home/xy/.pi/knowledge/vectors"\n    printf %s '
      + shQuote(options.vectorBytes.toString('base64'))
      + ' | base64 -d > "$target/home/xy/.pi/knowledge/vectors/kb.bin"' : '    :',
    '    ;;',
    '  *) exit 2 ;;',
    'esac',
  ].join('\n').replaceAll('/home/xy', home));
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
  // Stub cp: the scenario can make the settings.json restore fail, or the way the review's stub
  // did - corrupt the target, then exit 11. The eighth review's case: the target was the LIVE
  // settings.json, so the block exited 1 with the library swapped back and the config left
  // ``truncated''. With a temp file + rename the only file that can be damaged is a temporary.
  fs.writeFileSync(path.join(bin, 'cp'), [
    '#!/usr/bin/env bash',
    'printf "%s\\n" "$*" >> "' + path.join(root, 'cp-log') + '"',
    options.corruptCp
      ? '    printf "%s" "truncated" > "${@: -1}"\n    echo "stub cp: wrote half a file" >&2\n    exit 11'
      : '    :',
    options.failCp
      ? '    echo "stub cp: refusing to write settings.json" >&2\n    exit 1'
      : '    :',
    'exec "' + realCommand('cp') + '" "$@"',
  ].join('\n'));
  fs.chmodSync(path.join(bin, 'restic'), 0o755);
  fs.chmodSync(path.join(bin, 'mv'), 0o755);
  fs.chmodSync(path.join(bin, 'cp'), 0o755);

  // The backup fence also opens with `set -euo pipefail` and calls restic, so the rollback block
  // is picked out by something only it has: the settings bail-out.
  const fence = bashFences(path.join(DOCS, 'pi-knowledge-validation.md'))
    .find((entry) => entry.text.includes('pi-upgrade-gates.py restore-knowledge'));
  assert.ok(fence, 'no rollback fence found in docs/pi-knowledge-validation.md');
  const script = path.join(root, 'rollback.sh');
  const injected = [
    'import runpy,sys,os,types',
    'gate=runpy.run_path(' + JSON.stringify(GATES) + ')',
    'scope=gate["main"].__globals__',
    'original=os.rename; count=0',
    'def rename(src,dst):',
    ' global count',
    ' count+=1; open(' + JSON.stringify(path.join(root, 'mv-count')) + ',"w").write(str(count))',
    options.failSecondMv ? ' if count==2: raise OSError("injected swap failure")' : ' pass',
    ' return original(src,dst)',
    'os.rename=rename',
    ...(options.backupCollision ? ['scope["uuid"].uuid4=lambda:types.SimpleNamespace(hex="collision")'] : []),
    ...(options.failCp || options.corruptCp ? [
      'def fail_config(*args):',
      ' raise OSError("injected settings staging failure")',
      'scope["restore_config"]=fail_config',
    ] : []),
    'sys.argv=[' + JSON.stringify(GATES) + ',"restore-knowledge",*sys.argv[1:]]',
    'gate["main"]()',
  ].join('\n');
  fs.writeFileSync(script, 'python3 -c ' + shQuote(injected) + ' --repo ignored --id "${SNAP:?成功 ID}"\n');

  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: { TMPDIR: process.env.TMPDIR, PATH: bin + ':' + process.env.PATH, HOME: home,
      SNAP: options.snapshotId === undefined ? 'abc12345' : options.snapshotId, REPO: path.join(root, 'repo') },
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
      // A real system tree, because the gate no longer accepts a link name alone: `nixos` and
      // `kernel` have to exist under the link target, or a `system-N-link` naming a plain file
      // would pass as a generation.
      const tree = path.join(profile, 'store', 'generation-' + generation);
      fs.mkdirSync(tree, { recursive: true });
      fs.writeFileSync(path.join(tree, 'nixos'), 'nixos');
      fs.writeFileSync(path.join(tree, 'kernel'), 'kernel');
      fs.symlinkSync(tree, path.join(profile, 'system-' + generation + '-link'));
    }
    fs.symlinkSync(path.join(profile, 'system-' + currentGeneration + '-link'), path.join(profile, 'system'));
  }

  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md'))
    .find((entry) => entry.text.includes('pi-upgrade-gates.py nix-check'));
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
function nixAcceptanceSandbox({ current, active, generations = [1, 2, 3, 4] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nix-accept-'));
  const profile = path.join(root, 'profiles');
  const store = path.join(root, 'store');
  fs.mkdirSync(profile, { recursive: true });
  for (const generation of generations) {
    // Real directories: `readlink -f` has to resolve them, and the gate also requires the
    // `nixos` / `kernel` files that make a directory a system profile tree.
    const tree = path.join(store, 'generation-' + generation);
    fs.mkdirSync(tree, { recursive: true });
    fs.writeFileSync(path.join(tree, 'nixos'), 'nixos');
    fs.writeFileSync(path.join(tree, 'kernel'), 'kernel');
    fs.symlinkSync(tree, path.join(profile, 'system-' + generation + '-link'));
  }
  fs.symlinkSync(path.join(profile, 'system-' + current + '-link'), path.join(profile, 'system'));
  fs.mkdirSync(path.join(root, 'run'), { recursive: true });
  // `active: null` is the eighth review's other case: `/run/current-system` cannot be read at all
  // (no link). Both `readlink`s then answer the empty string, and `'' != ''` is false.
  if (active !== null) {
    fs.symlinkSync(path.join(store, 'generation-' + active), path.join(root, 'run', 'current-system'));
  }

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

test('the acceptance step accepts the generation nixos-rebuild-ng actually activates', () => {
  // The eighth review's layout: generations `18, 22*`. `rollback_temporary_profile` picks the
  // largest NON-current generation (18), not `CUR-1` (21, which does not exist). The old check
  // computed `22-1` and rejected a correct activation.
  const gaps = nixAcceptanceSandbox({ current: 22, active: 18, generations: [18, 22] });
  try {
    assert.equal(gaps.result.status, 0, 'system-18-link is what the installed code rolls back to: '
      + gaps.result.stderr);
    assert.match(gaps.result.stdout, /active=.*generation-18/, gaps.result.stdout);
  } finally {
    fs.rmSync(gaps.root, { recursive: true, force: true });
  }

  // Control: activated generation 22 (i.e. nothing happened) must still fail in that layout, so
  // the pass above is about generation 18 and not about accepting anything.
  const noop = nixAcceptanceSandbox({ current: 22, active: 22, generations: [18, 22] });
  try {
    assert.notEqual(noop.result.status, 0);
    assert.match(noop.result.stdout + noop.result.stderr, /激活的不是上一代/);
  } finally {
    fs.rmSync(noop.root, { recursive: true, force: true });
  }
});

test('the acceptance step fails when the running system cannot be read at all', () => {
  // Both `readlink`s returning the empty string used to satisfy `[ "$ACTIVE" != "$WANT" ]`, so the
  // block printed `active= want=` and exited 0 without having verified anything.
  const blind = nixAcceptanceSandbox({ current: 4, active: null });
  try {
    assert.notEqual(blind.result.status, 0, 'an unreadable /run/current-system must stop the block');
    assert.doesNotMatch(blind.result.stdout, /active= want=/,
      'an empty comparison must not be printed as if it compared something');
    assert.match(blind.result.stdout + blind.result.stderr, /读不到 .*current-system/);
  } finally {
    fs.rmSync(blind.root, { recursive: true, force: true });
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
    assert.deepEqual(fs.readFileSync(path.join(home, '.pi', backups[0], 'knowledge.db')), LIVE_DB);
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
    ['a snapshot containing an external settings link', { dbBytes: realSqliteDb(), snapshotSettingsLink: true }],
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
    // The eighth review's two cases. `want in packages` is true when BOTH versions are listed, so
    // the old gate printed "pinned to 0.12.0" for a config Pi could start at either version.
    ['settings.json listing 0.12.0 and 0.15.0', {
      dbBytes: realSqliteDb(),
      snapshotSettings: JSON.stringify({ packages: ['npm:pi-knowledge@0.12.0', 'npm:pi-knowledge@0.15.0'] }),
    }],
    // And "at least one table" accepted any database: this one is openable, quick_check is ok, and
    // it has a table - just not a pi-knowledge one.
    ['a plain SQLite database with only a documents table', {
      dbBytes: realSqliteDb(['con.execute("create table documents(id integer primary key, body text)")']),
    }],
  ];
  for (const [name, options] of scenarios) {
    const { root, home, result } = rollbackSandbox(options);
    try {
      assert.notEqual(result.status, 0, name + ': the block must stop');
      assert.deepEqual(fs.readFileSync(dbAt(home)), LIVE_DB,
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
    assert.deepEqual(fs.readFileSync(dbAt(home)), LIVE_DB,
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
    assert.deepEqual(fs.readFileSync(dbAt(home)), LIVE_DB,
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
    assert.deepEqual(fs.readFileSync(dbAt(home)), LIVE_DB,
      'the old database must be back in place, not the restored one');
    assert.deepEqual(backupsAt(home), [], 'no half-swap may be left in the backup name');
    const parked = fs.readdirSync(path.join(home, '.pi')).filter((name) => name.startsWith('knowledge.failed-restore.'));
    assert.equal(parked.length, 1, 'the restored library is kept for inspection, not deleted');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a half-written settings.json is never left in place', () => {
  // The eighth review's stub wrote garbage into the target and returned 11. With `cp -a` straight
  // onto `~/.pi/agent/settings.json`, the block exited 1 with the library swapped back and the
  // config left as `truncated`: a half-applied state nothing repaired. The block now copies to a
  // temporary file in the same directory, verifies it, and renames it into place.
  const { root, home, result } = rollbackSandbox({ dbBytes: realSqliteDb(), corruptCp: true });
  try {
    assert.notEqual(result.status, 0, 'a corrupt copy is an error');
    assert.equal(fs.readFileSync(path.join(home, '.pi', 'agent', 'settings.json'), 'utf8'),
      JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }),
      'the live settings.json must keep its full content');
    assert.deepEqual(fs.readFileSync(dbAt(home)), LIVE_DB,
      'and the old database must be back');
    assert.deepEqual(backupsAt(home), []);
    const agentDir = path.join(home, '.pi', 'agent');
    assert.deepEqual(fs.readdirSync(agentDir).filter((name) => name.includes('.new.')), [],
      'no temporary settings file may be left behind');
    // The copy that failed was a temporary, never the live file: the cp log proves where it wrote.
    assert.ok(!fs.existsSync(path.join(root, 'cp-log')), 'restore uses Python staging, never shell cp');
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
    .find((entry) => entry.text.includes('pi-upgrade-gates.py sync-config'));
  assert.ok(fence, 'no magic-context config sync block in docs/pi-upgrade.md');
  assert.match(fence.text, /pi-upgrade-gates.py sync-config/);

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

test('the vector-truncation gate resolves the path before it matches ~/tmp/kb-probe-*', (t) => {
  // A traversal starting with ~/tmp/kb-probe-* must be resolved before checking the prefix.
  // The fence also uses fstat on the opened vector to reject hardlinks before truncating.
  const fence = bashFences(path.join(DOCS, 'pi-knowledge-validation.md'))
    .find((entry) => entry.text.includes('pi-upgrade-gates.py truncate-isolated'));
  assert.ok(fence, 'no vector-truncation block in docs/pi-knowledge-validation.md');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-truncate-'));
  installGates(root);
  const probeTag = 'kb-probe-' + process.pid;
  const probeRoot = path.join(root, 'tmp', probeTag);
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

  const runFence = (dir, binDir = bin) => {
    if (fs.existsSync(log)) fs.rmSync(log);
    const script = path.join(root, 'truncate.sh');
    fs.writeFileSync(script, fence.text + '\n');
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { TMPDIR: process.env.TMPDIR, PATH: binDir + ':' + process.env.PATH, HOME: root, PI_KNOWLEDGE_DIR: dir },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
      calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim() : '',
    };
  };

  // A traversal with a plausible probe prefix must still resolve inside the isolated library.
  const traversal = probeRoot + '/../../' + path.relative(root, outside);
  assert.equal(path.resolve(traversal), outside, 'the traversal must reach the outside library');
  const prefix = (value) => spawnSync('bash', ['-c',
    'case "$1" in "$HOME"/tmp/kb-probe-*) echo MATCH;; *) echo NO_MATCH;; esac', 'bash', value],
    { encoding: 'utf8', timeout: 10000, env: { ...process.env, HOME: root } }).stdout.trim();
  assert.equal(prefix('/tmp/kb-probe-x/../../home/xy/.pi/knowledge'), 'NO_MATCH');
  assert.equal(prefix(root + '/tmp/kb-probe-x/../../.pi/knowledge'), 'MATCH');
  const knowledgeDoc = fs.readFileSync(path.join(DOCS, 'pi-knowledge-validation.md'), 'utf8');
  assert.match(knowledgeDoc, /truncate-isolated/);
  const refused = runFence(traversal);
  assert.notEqual(refused.status, 0, 'the traversal must be refused');
  assert.match(refused.stderr, /refusing|relative/);
  assert.equal(refused.calls, '', 'nothing may be truncated outside the isolated library');

  const direct = runFence(outside);
  assert.notEqual(direct.status, 0, 'a library outside /tmp/kb-probe-* must be refused');
  assert.equal(direct.calls, '');

  // Control: a real isolated library still works, so the gate is not refusing everything.
  const allowed = runFence(isolated);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(allowed.stdout.trim(), '32');
  assert.equal(fs.statSync(path.join(isolated, 'vectors/x.bin')).size, 32);

  const hardLib = path.join(probeRoot, 'hard', 'knowledge');
  fs.mkdirSync(path.join(hardLib, 'vectors'), { recursive: true });
  const external = path.join(outside, 'vectors/prod.bin');
  fs.linkSync(external, path.join(hardLib, 'vectors/hard.bin'));
  const hard = runFence(hardLib);
  assert.notEqual(hard.status, 0, 'an inode shared outside the sandbox must be refused');
  assert.match(hard.stderr, /refusing.*硬链接/);
  assert.equal(fs.statSync(external).size, 64, 'outside bytes must stay intact');

  // The eighth review's remaining hole: the LIBRARY is inside /tmp/kb-probe-* but the file is a
  // symlink to somewhere else. `ls` names it and `test -f` follows the link, so the old block
  // handed an outside file to `truncate`. Canonicalising the file too closes it.
  const linkedLib = path.join(probeRoot, 'linked', 'knowledge');
  fs.mkdirSync(path.join(linkedLib, 'vectors'), { recursive: true });
  fs.symlinkSync(path.join(outside, 'vectors', 'prod.bin'), path.join(linkedLib, 'vectors', 'linked.bin'));
  assert.equal(fs.realpathSync(path.join(linkedLib, 'vectors', 'linked.bin')),
    path.join(outside, 'vectors', 'prod.bin'), 'the fixture link really leaves the library');
  const viaLink = runFence(linkedLib);
  assert.notEqual(viaLink.status, 0, 'a vector that links out of the library must be refused');
  assert.match(viaLink.stderr, /refusing/);
  assert.equal(viaLink.calls, '', 'nothing outside vectors/ may be truncated');

  // And the file enumeration itself may be wrong (the review replaced it with a recording stub
  // that returned an ordinary file outside the library): the path is checked after resolution,
  // so where it came from does not matter.
  const binLs = path.join(root, 'bin-ls');
  fs.mkdirSync(binLs, { recursive: true });
  fs.writeFileSync(path.join(binLs, 'ls'),
    '#!/usr/bin/env bash\nprintf "%s\\n" ' + shQuote(path.join(outside, 'vectors', 'prod.bin')) + '\n');
  fs.chmodSync(path.join(binLs, 'ls'), 0o755);
  const viaLs = runFence(isolated, binLs);
  assert.equal(viaLs.status, 0, 'Python enumeration does not execute an external ls stub');
  assert.equal(viaLs.calls, '');
});

/**
 * Run the mc-experiment rollback block against a sandbox whose `git` and `cp` can fail on demand.
 *
 * The eighth review's case: `git checkout` returning 8 (or `cp` returning 9) was followed by the
 * log cleanup and `exit 0`, so a rollback that did nothing looked successful. The block now opens
 * with `set -euo pipefail` (and uses `git restore --`, the form the other doc uses).
 */
function mcRollbackSandbox(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-mc-rollback-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const repoCopy = path.join(home, '.pi', 'agent', 'magic-context-config', 'cortexkit', 'magic-context.jsonc');
  const live = path.join(home, '.config', 'cortexkit', 'magic-context.jsonc');
  fs.mkdirSync(path.dirname(repoCopy), { recursive: true });
  fs.mkdirSync(path.dirname(live), { recursive: true });
  fs.mkdirSync(path.join(home, '.pi', 'agent', 'tmp'), { recursive: true });
  fs.writeFileSync(repoCopy, '{ "repo": "rollback target" }\n');
  fs.writeFileSync(path.join(home, '.pi', 'agent', 'tmp', 'mc-experiment-20261121.log'), 'log\n');
  if (options.sameInode) fs.linkSync(repoCopy, live);
  else fs.writeFileSync(live, '{ "live": "upgraded" }\n');
  fs.mkdirSync(bin, { recursive: true });

  fs.writeFileSync(path.join(bin, 'git'), [
    '#!/usr/bin/env bash',
    'printf "%s\\n" "$*" >> "' + path.join(root, 'git-log') + '"',
    options.gitExit ? 'echo "stub git: restore failed" >&2\nexit ' + options.gitExit : 'exit 0',
  ].join('\n'));
  fs.writeFileSync(path.join(bin, 'cp'), [
    '#!/usr/bin/env bash',
    options.cpExit ? 'echo "stub cp: cannot copy" >&2\nexit ' + options.cpExit : 'exec "'
      + realCommand('cp') + '" "$@"',
  ].join('\n'));
  fs.chmodSync(path.join(bin, 'git'), 0o755);
  fs.chmodSync(path.join(bin, 'cp'), 0o755);

  const fence = bashFences(path.join(DOCS, 'mc-experiment-design.md'))
    .find((entry) => entry.text.includes('mc-experiment-') && /^\s*git (restore|checkout)/m.test(entry.text));
  assert.ok(fence, 'no mc-experiment rollback block in docs/mc-experiment-design.md');
  assert.doesNotMatch(fence.text, /^\s*git checkout --/m,
    'the block must use `git restore --` like the other doc (the `checkout --` form is the one that was reviewed)');
  const script = path.join(root, 'rollback.sh');
  fs.writeFileSync(script, (options.cdExit ? 'cd() { return ' + options.cdExit + '; };\n' : '') + fence.text + '\n');
  const result = spawnSync('bash', [script], {
    encoding: 'utf8', env: { ...process.env, PATH: bin + ':' + process.env.PATH, HOME: home },
  });
  const logLeft = fs.readdirSync(path.join(home, '.pi', 'agent', 'tmp'))
    .filter((name) => name.startsWith('mc-experiment-'));
  return { result, home, repoCopy, live, logLeft };
}

test('the mc-experiment rollback stops when git restore or cp fails', (t) => {
  // 1) `git restore` fails: the block must stop. The old one went on to `rm -f` the logs and
  //    exited 0, so "the rollback ran" was a claim about nothing.
  const gitFailed = mcRollbackSandbox(t, { gitExit: 8 });
  assert.equal(gitFailed.result.status, 8, 'git\'s exit code must be the block\'s');
  assert.equal(fs.readFileSync(gitFailed.live, 'utf8'), '{ "live": "upgraded" }\n',
    'the live config must not be touched when git fails');
  assert.deepEqual(gitFailed.logLeft, ['mc-experiment-20261121.log'],
    'a failed rollback must not reach the log cleanup and still look finished');
  assert.match(fs.readFileSync(path.join(gitFailed.home, '.pi', 'agent', 'magic-context-config',
    'cortexkit', 'magic-context.jsonc'), 'utf8'), /rollback target/);

  // 2) `cp` fails after git succeeded: same conclusion, and the live file keeps its content.
  const cpFailed = mcRollbackSandbox(t, { cpExit: 9 });
  assert.equal(cpFailed.result.status, 9, 'cp\'s exit code must reach the caller');
  assert.equal(fs.readFileSync(cpFailed.live, 'utf8'), '{ "live": "upgraded" }\n');
  assert.deepEqual(cpFailed.logLeft, ['mc-experiment-20261121.log']);

  // 3) Control: both succeed, so the failures above are not "the block always fails".
  const ok = mcRollbackSandbox(t);
  assert.equal(ok.result.status, 0, ok.result.stderr);
  assert.equal(fs.readFileSync(ok.live, 'utf8'), '{ "repo": "rollback target" }\n',
    'the repository copy is copied over the live config');
  assert.deepEqual(ok.logLeft, [], 'the log cleanup runs only after a successful rollback');

  // 4) Same inode (this machine's real layout): the copy is skipped instead of failing, so the
  //    documented block still exits 0 there.
  const same = mcRollbackSandbox(t, { sameInode: true });
  assert.equal(same.result.status, 0, same.result.stderr);
  assert.match(same.result.stdout, /是同一个文件/);
});

test('knowledge backup and rollback reject missing or mismatched vectors before publication or moves', (t) => {
  const source = fs.readFileSync(path.join(AGENT, 'npm/node_modules/pi-knowledge/dist/src/storage/sqlite.js'), 'utf8');
  const schema = /const SCHEMA_SQL = `([\s\S]*?)`;/.exec(source)[1];
  const dbBytes = realSqliteDb(['con.executescript(' + JSON.stringify(schema) + ')',
    'con.execute("insert into schema_version values(5)")',
    'con.execute("insert into knowledge_bases(id,name,created_at,updated_at,chunk_count,embedding_dimension) values(\'kb\',\'kb\',0,0,1,2)")',
    'con.execute("insert into chunks(id,kb_id,content_hash,content,content_tokenized,file_path,indexed_at) values(\'c\',\'kb\',\'h\',\'word\',\'word\',\'f\',0)")']);
  const valid = Buffer.alloc(16); valid.writeUInt32LE(1); valid.writeUInt32LE(2, 4);
  const wrongCount = Buffer.from(valid); wrongCount.writeUInt32LE(2);
  const wrongDim = Buffer.from(valid); wrongDim.writeUInt32LE(3, 4);
  const race = backupSandbox(t, { dbBytes, vectorBytes: valid, missingSnapshotVector: true });
  assert.notEqual(race.result.status, 0, 'a missing planned vector in restic ls must fail');
  assert.match(race.result.stderr, /快照缺少计划文件成员/);
  assert.equal(race.result.stdout, '', 'do not publish a candidate ID');
  for (const vectorBytes of [undefined, valid.subarray(0, 4), valid.subarray(0, 12), wrongCount, wrongDim, valid]) {
    const good = vectorBytes === valid;
    const backup = backupSandbox(t, { dbBytes, vectorBytes });
    assert.equal(backup.result.status === 0, good, backup.result.stderr);
    if (!good) assert.doesNotMatch(backup.result.stdout, /已落盘|a1b2c3d4e5f60718/);
    const restored = rollbackSandbox({ dbBytes, vectorBytes });
    try {
      assert.equal(restored.result.status === 0, good, restored.result.stderr);
      assert.equal(fs.existsSync(path.join(restored.root, 'mv-count')), good, 'no move before vector validation');
      if (!good) {
        assert.match(restored.result.stderr, /向量/);
        assert.deepEqual(fs.readFileSync(dbAt(restored.home)), LIVE_DB);
      }
    } finally { fs.rmSync(restored.root, { recursive: true, force: true }); }
  }
});

test('settings capture freezes linked content and rejects tampered or linked restored copies', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-capture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'settings.json'), target = path.join(root, 'outside.json');
  const dest = path.join(root, 'capture'); fs.mkdirSync(dest);
  const original = JSON.stringify({ packages: ['npm:pi-knowledge@0.12.0'], note: 'snapshot' });
  fs.writeFileSync(target, original); fs.symlinkSync(target, source);
  const gate = (...args) => spawnSync('python3', [GATES, ...args], { encoding: 'utf8', timeout: 10000,
    env: { ...process.env, PYTHONOPTIMIZE: '1' } });
  assert.notEqual(gate('pin', source).status, 0);
  assert.equal(gate('capture', source, dest).status, 0);
  const record = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json'), 'utf8'));
  assert.equal(record.link_target, target); assert.match(record.sha256, /^[a-f0-9]{64}$/);
  fs.writeFileSync(target, original.replace('snapshot', 'AFTER SNAPSHOT'));
  assert.equal(gate('captured', dest).status, 0);
  assert.equal(fs.readFileSync(path.join(dest, 'settings.json'), 'utf8'), original);
  assert.equal(fs.lstatSync(path.join(dest, 'settings.json')).isSymbolicLink(), false);
  fs.writeFileSync(path.join(dest, 'settings.json'), fs.readFileSync(target));
  assert.notEqual(gate('captured', dest).status, 0);
  fs.rmSync(path.join(dest, 'settings.json')); fs.symlinkSync(target, path.join(dest, 'settings.json'));
  assert.notEqual(gate('captured', dest).status, 0);
  const linkedDirectory = path.join(root, 'capture-link'); fs.symlinkSync(dest, linkedDirectory);
  assert.notEqual(gate('captured', linkedDirectory).status, 0);
  for (const [paths, good] of [[PAIR, true], [[...PAIR, '/home/xy/tmp/knowledge-settings.abc123'], true],
    [[...PAIR, '/outside'], false], [[...PAIR, '/home/xy/tmp/knowledge-settings.abc/../outside'], false]]) {
    const r = spawnSync('python3', [GATES, 'capture-path', '/home/xy', ...PAIR], {
      input: JSON.stringify([{ paths }]), encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status === 0, good, r.stderr);
  }
});

// review-3: every accepted package spelling must participate in all three pin gates.
test('all knowledge pin gates reject source objects and bare duplicate npm declarations', () => {
  const fence = bashFences(path.join(DOCS, 'pi-knowledge-validation.md')).find((x) => x.text.includes('pi-upgrade-gates.py restore-knowledge'));
  assert.ok(fence);
  const gates = ['import runpy,sys\nsys.argv = [' + JSON.stringify(GATES)
      + ', "pin", *sys.argv[1:]]\nrunpy.run_path(sys.argv[0], run_name="__main__")'];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-pin-'));
  try {
    const file = path.join(root, 'settings.json');
    for (const source of ['npm:pi-knowledge', { source: 'npm:pi-knowledge@0.15.0' }, { source: 'npm:pi-knowledge' }]) {
      fs.writeFileSync(file, JSON.stringify({ packages: ['npm:pi-knowledge@0.12.0', source] }));
      for (const code of gates) {
        const result = spawnSync('python3', ['-c', code, file], { encoding: 'utf8', timeout: 10000 });
        assert.notEqual(result.status, 0, result.stdout + result.stderr);
      }
      const run = rollbackSandbox({ dbBytes: realSqliteDb(), snapshotSettings: fs.readFileSync(file, 'utf8') });
      try {
        assert.notEqual(run.result.status, 0);
        assert.deepEqual(fs.readFileSync(dbAt(run.home)), LIVE_DB);
        assert.equal(fs.existsSync(path.join(run.root, 'mv-count')), false);
      } finally { fs.rmSync(run.root, { recursive: true, force: true }); }
    }
    fs.writeFileSync(file, JSON.stringify({ packages: [{ source: 'npm:pi-knowledge@0.12.0' }] }));
    for (const code of gates) assert.equal(spawnSync('python3', ['-c', code, file], { timeout: 10000 }).status, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('knowledge rollback rejects same-name tables with only id columns', () => {
  const bytes = realSqliteDb(['con.execute("create table schema_version(id)")',
    'con.execute("create table knowledge_bases(id)")', 'con.execute("create table chunks(id)")']);
  const sixNames = ['schema_version', 'knowledge_bases', 'chunks', 'indexing_jobs', 'symbols', 'chunks_fts'];
  const columnsMissing = realSqliteDb(sixNames.map((name) => 'con.execute("create table ' + name + '(id)")'));
  const badColumns = rollbackSandbox({ dbBytes: columnsMissing });
  try {
    assert.notEqual(badColumns.result.status, 0);
    assert.match(badColumns.result.stderr, /schema_version 缺少列 version/);
    assert.equal(fs.existsSync(path.join(badColumns.root, 'mv-count')), false);
  } finally { fs.rmSync(badColumns.root, { recursive: true, force: true }); }
  const { root, home, result } = rollbackSandbox({ dbBytes: bytes });
  try {
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(fs.readFileSync(dbAt(home)), LIVE_DB);
    assert.equal(fs.existsSync(path.join(root, 'mv-count')), false);
    assert.doesNotMatch(result.stdout, /knowledge.db 可用/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('knowledge rollback rejects broken FTS structure, synchronization and index content before any move', () => {
  const source = fs.readFileSync(path.join(AGENT, 'npm/node_modules/pi-knowledge/dist/src/storage/sqlite.js'), 'utf8');
  const schema = /const SCHEMA_SQL = `([\s\S]*?)`;/.exec(source)[1];
  const setup = ['con.executescript(' + JSON.stringify(schema) + ')',
    'con.execute("insert into schema_version values(5)")'];
  const mutations = ['chunks_ai', 'chunks_ad', 'chunks_au'].flatMap((name) => [
    'drop trigger ' + name + ';',
    'drop trigger ' + name + '; create trigger ' + name + ' after insert on chunks begin select 1; end;',
  ]);
  mutations.push('drop table chunks_fts; create virtual table chunks_fts using fts5(content_tokenized);');
  for (const mutation of mutations) {
    const bytes = realSqliteDb([...setup, 'con.executescript(' + JSON.stringify(mutation) + ')']);
    const run = rollbackSandbox({ dbBytes: bytes });
    try {
      assert.notEqual(run.result.status, 0, mutation + ': ' + run.result.stdout);
      assert.match(run.result.stderr, /FTS/);
      assert.equal(fs.existsSync(path.join(run.root, 'mv-count')), false);
      assert.deepEqual(fs.readFileSync(dbAt(run.home)), LIVE_DB);
    } finally { fs.rmSync(run.root, { recursive: true, force: true }); }
  }
  const stale = realSqliteDb([...setup, 'con.execute("drop trigger chunks_ai")',
    'con.execute("insert into knowledge_bases(id,name,created_at,updated_at) values(\'kb\',\'kb\',0,0)")',
    'con.execute("insert into chunks(id,kb_id,content_hash,content,content_tokenized,file_path,indexed_at) values(\'c\',\'kb\',\'h\',\'rollbackprobe\',\'rollbackprobe\',\'f\',0)")',
    'con.executescript(' + JSON.stringify(schema) + ')']);
  const run = rollbackSandbox({ dbBytes: stale });
  try {
    assert.notEqual(run.result.status, 0, run.result.stdout);
    assert.match(run.result.stderr, /FTS 完整性/);
    assert.equal(fs.existsSync(path.join(run.root, 'mv-count')), false);
  } finally { fs.rmSync(run.root, { recursive: true, force: true }); }
});

test('all rollback destination collisions stop before any database move', () => {
  for (const backupCollision of ['file', 'symlink']) {
    const { root, home, result } = rollbackSandbox({ dbBytes: realSqliteDb(), backupCollision });
    try {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /目标已占用/);
      assert.equal(fs.existsSync(path.join(root, 'mv-count')), false, 'no moves before preflight finishes');
      assert.deepEqual(fs.readFileSync(dbAt(home)), LIVE_DB);
      assert.equal(fs.readFileSync(path.join(home, '.pi/agent/settings.json'), 'utf8'),
        JSON.stringify({ packages: ['npm:pi-knowledge@0.15.0'] }));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('both backup blocks reject exit 3 even with a summary, exit 11, and missing IDs', (t) => {
  for (const document of ['pi-upgrade.md', 'pi-knowledge-validation.md']) {
    const happy = backupSandbox(t, { document });
    assert.equal(happy.result.status, 0, happy.result.stderr);
    assert.match(happy.result.stdout, /a1b2c3d4e5f60718/);
    if (document === 'pi-upgrade.md') {
      const configMissing = backupSandbox(t, { document, missingConfig: true });
      assert.notEqual(configMissing.result.status, 0);
      assert.equal(configMissing.result.stdout, '');
      assert.match(configMissing.result.stderr, /缺少非空常规文件/);
      const missing = backupSandbox(t, { document, missingSource: true });
      assert.notEqual(missing.result.status, 0);
      assert.match(missing.result.stderr, /缺少资产目录/);
      assert.doesNotMatch(missing.result.stdout, /a1b2c3d4e5f60718/);
    }
    const partial = backupSandbox(t, { document, postPaths: ['/one-path-only'] });
    assert.notEqual(partial.result.status, 0);
    assert.match(partial.result.stderr, /host\/paths|捕获路径/);
    assert.doesNotMatch(partial.result.stdout, /已落盘|^a1b2c3d4e5f60718$/m);
    assert.doesNotMatch(happy.fence.text, /snapshots --tag/, 'new backups use their own summary');
    for (const options of [
      { backupExit: 3, emitSummaryOnFailure: true }, { backupExit: 11 },
      { summary: null }, { summary: JSON.stringify({ message_type: 'summary', snapshot_id: null }) },
      { summary: JSON.stringify({ message_type: 'summary', snapshot_id: '' }) },
    ]) {
      const failed = backupSandbox(t, { document, ...options });
      assert.notEqual(failed.result.status, 0, document + ': ' + failed.result.stdout + failed.result.stderr);
      assert.doesNotMatch(failed.result.stdout, /a1b2c3d4e5f60718|已落盘/, 'failure never prints a success ID');
    }
  }
});

test('mc rollback stops at a failed cd before restore, copy, or cleanup', (t) => {
  const failed = mcRollbackSandbox(t, { cdExit: 36 });
  assert.equal(failed.result.status, 36);
  assert.equal(fs.readFileSync(failed.live, 'utf8'), '{ "live": "upgraded" }\n');
  assert.equal(fs.existsSync(path.join(failed.home, '..', 'git-log')), false);
  assert.deepEqual(failed.logLeft, ['mc-experiment-20261121.log']);
});

test('mc rollback reads committed HEAD when experiment config is staged in the index', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-mc-head-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home'); const repo = path.join(home, '.pi/agent');
  const rel = 'magic-context-config/cortexkit/magic-context.jsonc';
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.mkdirSync(path.join(home, '.config/cortexkit'), { recursive: true });
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', timeout: 10000 });
    assert.equal(r.status, 0, r.stderr); return r;
  };
  git(['init', '-q']);
  fs.writeFileSync(path.join(repo, rel), 'committed baseline\n');
  git(['add', rel]); git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'baseline']);
  fs.writeFileSync(path.join(repo, rel), 'staged experiment\n'); git(['add', rel]);
  fs.writeFileSync(path.join(home, '.config/cortexkit/magic-context.jsonc'), 'live experiment\n');
  const fence = bashFences(path.join(DOCS, 'mc-experiment-design.md'))
    .find((x) => x.text.includes('git restore'));
  const r = spawnSync('bash', ['-c', fence.text], { encoding: 'utf8', timeout: 10000, env: { ...process.env, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(home, '.config/cortexkit/magic-context.jsonc'), 'utf8'), 'committed baseline\n');
  assert.match(git(['show', ':' + rel]).stdout, /staged experiment/, 'index remains an independent input');
});

test('HM switch failure never activates the current generation', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-hm-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = path.join(root, '.local/state/nix/profiles/home-manager');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'activate'), '#!/usr/bin/env bash\necho activated\n', { mode: 0o755 });
  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md')).find((x) => x.text.includes('nix-env --switch-generation'));
  for (const exit of [1, 0]) {
    const code = 'nix-env() { case "$*" in *--switch-generation*) return ' + exit + ';; *) return 0;; esac; };\n' + fence.text;
    const r = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 10000, env: { ...process.env, HOME: root } });
    assert.equal(r.status, exit, r.stderr);
    if (exit) assert.doesNotMatch(r.stdout, /activated/); else assert.match(r.stdout, /activated/);
  }
});

test('MC baseline claims and knowledge step references match their documented checks', () => {
  const mc = fs.readFileSync(path.join(DOCS, 'mc-experiment-design.md'), 'utf8');
  assert.match(mc, /只分别校验两份配置的钉住值/);
  assert.doesNotMatch(mc, /校验两份一致|当前约 \d+ MB/);
  assert.match(mc, /du -sb ~\/\.pi\/agent\/magic-context-storage/);
  const knowledge = fs.readFileSync(path.join(DOCS, 'pi-knowledge-validation.md'), 'utf8');
  assert.match(knowledge, /与前置步骤 3 的已知答案对照表/);
  assert.match(knowledge, /回滚会复核同一知识库、配置与可选配置捕获路径/);
  assert.doesNotMatch(knowledge, /与步骤 0 的对照表|`want`/);
});
