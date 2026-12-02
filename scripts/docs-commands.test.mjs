// The docs' bash blocks are instructions, not illustration: an operator pastes them. Three
// review rounds in a row found blocks that could not run at all (`git checkout -- <file>`,
// `git revert <SHA>`, `truncate -s 50% <file>` - the angle brackets are shell redirections, so
// `bash -n` exits 2).
//
// This file used to drive the automated backup/rollback gate in `scripts/` (a Python program with
// its own test file). It was removed on 2026-11-22 (12 adversarial review rounds, negative net
// benefit) and the key judgements went back to the operator, so the checks that remain are the
// ones a machine can still make about a *document*:
//
//   1. every ```bash fence in docs/ and AGENTS.md parses (`bash -n`) - including the fences
//      indented inside numbered lists, which a `^```` scanner silently skipped - and carries no
//      angle-bracket placeholder, because `<...>` in a pasted command is a redirection;
//   2. rules about pasted commands that a syntax check cannot see: one block never runs two
//      rollback mechanisms, a restic restore always lands in a fresh directory, `--ready`'s exit
//      code is checked instead of ignored, a backup block never swallows its own failures, and a
//      copy of magic-context.jsonc compares the two paths first (they are one inode here, and
//      `cp` then exits 1 with `为同一文件`);
//   3. the test inventory in docs/pi-upgrade.md matches what git tracks, case counts included;
//   4. the acceptance entry point refuses `--test-name-pattern`/`--test-skip-pattern`/`--test-only`:
//      with a pattern that matches nothing Node reports each FILE as one passing case, so
//      `bash scripts/run-tests.sh` printed `8/8` and exited 0 after running zero cases;
//   5. the operator-driven blocks that do remain - the mc-experiment rollback and the
//      home-manager generation switch - really stop when `git`/`cp`/`nix-env` fail.
//
// Inventory - `node --test scripts/docs-commands.test.mjs` prints the count; the number is not
// written here (a hand-maintained total claimed 8 while 9 cases existed).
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
 * Fences may be indented: docs/pi-knowledge-validation.md puts blocks inside numbered list items,
 * and a `/^```/` scanner steps over them without a word.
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

/**
 * An angle-bracket placeholder in a command, e.g. `git revert <SHA>` or `--id <快照ID>`.
 *
 * `<` is a redirection, so such a block is not merely unclear, it cannot be pasted. Variables are
 * the documented way to carry a value from one block to the next (`SNAP`, `GEN`, `RESTORE`).
 */
function placeholderProblem(text) {
  const commands = text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
  const hit = /<[A-Za-z_\u4e00-\u9fff][\w.\-\u4e00-\u9fff]*>/.exec(commands);
  return hit ? 'contains the placeholder ' + hit[0] + ' (`<` is a redirection; assign a variable)' : '';
}

test('every bash fence in the docs parses, and the checker catches a bad one', () => {
  // Negative case first: the exact shape that failed three reviews must be flagged, otherwise a
  // green run below proves nothing about the checker.
  for (const bad of ['git add <本次改动文件>', 'git revert <SHA>', 'truncate -s 50% <file>']) {
    assert.notEqual(syntaxError(bad), '', JSON.stringify(bad) + ' must not parse');
    assert.notEqual(placeholderProblem(bad), '', JSON.stringify(bad) + ' must be flagged');
  }
  assert.equal(syntaxError('FILE=README.md\ngit add -- "$FILE"'), '');
  assert.equal(placeholderProblem('SNAP=$(cat "$HOME/tmp/pi-last-snapshot-id")\nrestic snapshots "$SNAP"'), '');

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
      const placeholder = placeholderProblem(fence.text);
      if (placeholder !== '') failures.push(path.relative(AGENT, file) + ':' + fence.start + ' ' + placeholder);
    }
  }
  assert.ok(count >= 20, 'the docs are expected to carry at least 20 bash blocks, found ' + count);
  assert.deepEqual(failures, [], 'these fences cannot be pasted:\n' + failures.join('\n'));

  // Rendered markdown is what the operator actually copies; a block that renders differently from
  // the source (or not at all) is a different instruction than the one checked above.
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
      assert.equal(placeholderProblem(block), '', name + ': rendered bash must carry no placeholder');
      for (const [, script] of block.matchAll(/scripts\/([\w.-]+\.(?:py|mjs|sh))/g)) {
        assert.ok(fs.existsSync(path.join(AGENT, 'scripts', script)),
          name + ': the fence calls scripts/' + script + ', which does not exist');
      }
    }
  }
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
      fs.writeFileSync(path.join(root, 'node'),
        '#!/usr/bin/env bash\nprintf "%s\\n" ' + shQuote(output) + '\n', { mode: 0o755 });
      const zero = spawnSync('bash', [runner], { encoding: 'utf8', timeout: 10000,
        env: { ...process.env, NODE_TEST_CONTEXT: '', NODE_OPTIONS: '', PATH: root + ':' + process.env.PATH } });
      assert.notEqual(zero.status, 0, 'zero-case output must fail: ' + JSON.stringify(output));
      assert.match(zero.stderr, /zero-case/);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

/** `test(` at the start of a line, which is how this repo writes its cases. */
const declaredCases = (file) => (fs.readFileSync(path.join(AGENT, file), 'utf8').match(/^test\(/gm) || []).length;

test('the test inventory in docs/pi-upgrade.md matches the repository', () => {
  // A hand-maintained list drifts: the doc once said "these 7 *.test.mjs" while the repository
  // tracked 9, and the case counts rot the moment a case is added. Both are compared here.
  const text = fs.readFileSync(path.join(DOCS, 'pi-upgrade.md'), 'utf8');
  const rows = [...text.matchAll(/^\|\s*`([\w./-]+\.test\.mjs)`\s*\|\s*(\d+)\s*\|/gm)]
    .map((match) => ({ file: match[1], cases: Number(match[2]) }));
  assert.ok(rows.length > 0, 'docs/pi-upgrade.md must carry the test inventory table');
  assert.deepEqual(rows.map((row) => row.file).sort(), trackedTestFiles(),
    'the inventory must list exactly the tracked *.test.mjs files');
  for (const row of rows) {
    assert.equal(row.cases, declaredCases(row.file),
      'docs/pi-upgrade.md quotes ' + row.cases + ' cases for ' + row.file
      + ' but it declares ' + declaredCases(row.file));
  }

  // The extractor itself has to notice a missing entry, otherwise the check above is vacuous.
  const short = text.replace(rows[0].file, 'scripts/not-a-real-file.test.mjs');
  assert.notDeepEqual(
    [...short.matchAll(/^\|\s*`([\w./-]+\.test\.mjs)`\s*\|\s*(\d+)\s*\|/gm)].map((match) => match[1]).sort(),
    trackedTestFiles());

  // The explicit entry point must derive its list from git too, not from a second hand-written
  // array that can drift from this one.
  const runner = fs.readFileSync(path.join(AGENT, 'scripts', 'run-tests.sh'), 'utf8');
  assert.match(runner, /git ls-files -- '\*\.test\.mjs'/, 'run-tests.sh must list tracked test files');
  assert.match(runner, /node --test/, 'run-tests.sh must hand the list to node --test');
  assert.doesNotMatch(runner, /pi-doctor\.test\.mjs/, 'run-tests.sh must not hard-code file names');

  // Every tracked file must also be in the list `scripts/pi-doc-numbers.mjs` sums, or the two
  // entry points report different totals.
  const numbers = fs.readFileSync(path.join(AGENT, 'scripts', 'pi-doc-numbers.mjs'), 'utf8');
  const listed = [...numbers.matchAll(/^\s*'([\w./-]+\.test\.mjs)',$/gm)].map((match) => match[1]).sort();
  assert.deepEqual(listed, trackedTestFiles(), 'pi-doc-numbers.mjs DEFAULT_TEST_FILES must equal the tracked files');
});

/** A block that would run two different rollback mechanisms if pasted whole. */
function rollbackMechanisms(text) {
  return text.includes('git restore') && text.includes('git revert');
}

/** A restore that writes into a fixed path, or is verified with `ls` instead of a file test. */
function restoreTargetProblem(text) {
  if (!/restic .*restore/.test(text)) return '';
  if (/--target\s+\/tmp\/restore\b/.test(text)) return 'restores into the fixed /tmp/restore';
  if (!/mktemp -d|\$\(date \+%s\)/.test(text)) {
    return 'does not restore into a fresh directory (`mktemp -d` or a `$(date +%s)`-suffixed new path)';
  }
  if (/^\s*ls\s+\$RESTORE/m.test(text)) return 'verifies the restore with ls';
  return '';
}

/** A backup entry whose `--ready` exit code is dropped. */
function readyGuardProblem(text) {
  if (!text.includes('--ready')) return '';
  if (/if\s+!\s+(?:\S+\s+)?\S*backup-restic\.sh"?\s+--ready/.test(text)) return '';
  return 'calls --ready without checking its exit code';
}

/**
 * A block that runs a real backup but keeps going (and exits 0) when it fails.
 *
 * The review's negative case: `restic backup` exits 11, the block still prints the previous
 * `SNAP` value and exits 0. Checking `--ready` was not enough - the backup and the selection are
 * the steps that produce the data. Exit 3 (source read incomplete) and 11 (repository locked) both
 * leave a snapshot that is not a rollback point.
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

/**
 * A block that copies one of the two live config files over a path that may be the same file.
 *
 * On this machine `~/.config/cortexkit/magic-context.jsonc` and the repo copy share one inode
 * (`test -ef` is true), so the documented `cp` answered `cp: '…' 与 '…' 为同一文件` and exited 1.
 * The block has to compare first.
 */
function configSyncProblem(text) {
  if (!/\.config\/cortexkit/.test(text) || !/magic-context-config/.test(text) || !/^\s*cp\b/m.test(text)) return '';
  if (/\[.*-ef.*\]/.test(text)) return '';
  return 'copies the live magic-context.jsonc to/from magic-context-config/ without a `test -ef` check'
    + ' (the two paths can be one inode, and cp then exits 1)';
}

test('a pasted block follows the safety rules: one rollback mechanism, checked exits, fresh restore target', (t) => {
  // Negative cases first: each rule must flag the shape the review found.
  assert.equal(rollbackMechanisms('git restore -- AGENTS.md\ngit revert --no-edit HEAD'), true);
  assert.equal(rollbackMechanisms('git restore -- AGENTS.md'), false);
  assert.equal(restoreTargetProblem('restic -r "$REPO" restore "$SNAP" --target /tmp/restore'),
    'restores into the fixed /tmp/restore');
  assert.equal(restoreTargetProblem('restic -r "$REPO" restore "$SNAP" --target "$T"\nls "$T/home"'),
    'does not restore into a fresh directory (`mktemp -d` or a `$(date +%s)`-suffixed new path)');
  assert.equal(restoreTargetProblem('set -euo pipefail\nRESTORE="$HOME/tmp/restore-$(date +%s)"\n'
    + 'restic -r "$REPO" restore "$SNAP" --target "$RESTORE"'), '');
  assert.equal(readyGuardProblem('~/.pi/agent/scripts/backup-restic.sh --ready'),
    'calls --ready without checking its exit code');
  assert.equal(readyGuardProblem('if ! ~/.pi/agent/scripts/backup-restic.sh --ready; then exit 1; fi'), '');
  assert.equal(readyGuardProblem('if ! bash "$HOME/.pi/agent/scripts/backup-restic.sh" --ready; then exit 1; fi'), '');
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
 * Run the config-sync block of docs/pi-upgrade.md against a sandbox where the live config and the
 * repo copy are either one inode (this machine's layout) or two files.
 */
function mcConfigSyncChecks(t) {
  const fence = bashFences(path.join(DOCS, 'pi-upgrade.md'))
    .find((entry) => entry.text.includes('magic-context-config') && /-ef/.test(entry.text));
  assert.ok(fence, 'no config-sync block in docs/pi-upgrade.md');
  for (const sameInode of [true, false]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-mc-sync-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, 'home');
    const repoCopy = path.join(home, '.pi/agent/magic-context-config/cortexkit/magic-context.jsonc');
    const live = path.join(home, '.config/cortexkit/magic-context.jsonc');
    fs.mkdirSync(path.dirname(repoCopy), { recursive: true });
    fs.mkdirSync(path.dirname(live), { recursive: true });
    fs.writeFileSync(repoCopy, sameInode ? '{ "same": "inode" }\n' : '{ "repo": "old" }\n');
    if (sameInode) fs.linkSync(repoCopy, live);
    else fs.writeFileSync(live, '{ "live": "upgraded" }\n');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    // `tar`, `pgrep` and `git status` are not what this check is about; the block only has to
    // reach the `[ -ef ]` decision and the copy.
    fs.mkdirSync(path.join(home, '.pi/agent'), { recursive: true });
    for (const name of ['pgrep', 'tar', 'git']) {
      fs.writeFileSync(path.join(bin, name), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
    }
    fs.writeFileSync(path.join(bin, 'pgrep'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    fs.mkdirSync(path.join(home, '.pi/agent/vendor/node_modules/@cortexkit/pi-magic-context'), { recursive: true });
    const script = path.join(root, 'sync.sh');
    fs.writeFileSync(script, fence.text + '\n');
    const result = spawnSync('bash', [script], {
      encoding: 'utf8', timeout: 10000, env: { ...process.env, HOME: home, PATH: bin + ':' + process.env.PATH },
    });
    assert.equal(result.status, 0, (sameInode ? 'same inode: ' : 'two files: ') + result.stderr);
    assert.equal(fs.readFileSync(repoCopy, 'utf8'), sameInode ? '{ "same": "inode" }\n' : '{ "live": "upgraded" }\n',
      'the repo copy ends up holding the live content');
  }
}

/** Single-quoted shell string (base64 never contains a quote, but keep it honest). */
const shQuote = (text) => "'" + String(text).split("'").join("'\\''") + "'";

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
  git(['add', rel]);
  // `commit.gpgsign=false`: the operator's global config signs with an ssh key that a read-only
  // `bwrap` sandbox masks, and signing is irrelevant to what this fixture proves. Without it the
  // setup commit fails here with exit 128 and the case reports a false failure.
  git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'baseline']);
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
  assert.ok(fence, 'no home-manager rollback block in docs/pi-upgrade.md');
  for (const exit of [1, 0]) {
    const code = 'nix-env() { case "$*" in *--switch-generation*) return ' + exit + ';; *) return 0;; esac; };\n' + fence.text;
    const r = spawnSync('bash', ['-c', code], { encoding: 'utf8', timeout: 10000, env: { ...process.env, HOME: root } });
    assert.equal(r.status, exit, r.stderr);
    if (exit) assert.doesNotMatch(r.stdout, /activated/); else assert.match(r.stdout, /activated/);
  }
});

test('the docs say the judgements are the operator\'s, and the mc baseline claims match their checks', () => {
  const upgrade = fs.readFileSync(path.join(DOCS, 'pi-upgrade.md'), 'utf8');
  assert.match(upgrade, /本流程不含任何自动闸门脚本，关键判断由操作者完成/);
  assert.doesNotMatch(upgrade, /python3 scripts\/\w+-gates/);
  const mc = fs.readFileSync(path.join(DOCS, 'mc-experiment-design.md'), 'utf8');
  assert.match(mc, /只分别校验两份配置的钉住值/);
  assert.doesNotMatch(mc, /校验两份一致|当前约 \d+ MB/);
  assert.match(mc, /du -sb ~\/\.pi\/agent\/magic-context-storage/);
  const knowledge = fs.readFileSync(path.join(DOCS, 'pi-knowledge-validation.md'), 'utf8');
  assert.match(knowledge, /本文件不含任何自动闸门脚本，关键判断由操作者完成/);
  assert.match(knowledge, /向量文件必须成套出现/);
  assert.match(knowledge, /`settings\.json` 需与库版本匹配/);
  assert.match(knowledge, /vendor\/pi-knowledge/);
  assert.match(knowledge, /pi-knowledge-identity\.mjs --verify/);
  const delivery = fs.readFileSync(path.join(AGENT, 'vendor/pi-knowledge/README.md'), 'utf8');
  assert.match(delivery, /352d976826821c2534e3ef067bf3c50625c40f16/);
  assert.match(delivery, /npm ci 会还原上游裸包/);
  assert.doesNotMatch(knowledge, /python3 scripts\/\w+-gates|自动校验通过/);
});
