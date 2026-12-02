#!/usr/bin/env bash
# The explicit test entry point: every git-tracked *.test.mjs, and nothing else.
#
# Why not bare `node --test`: Node 24's discovery ignores .gitignore and only skips
# `node_modules` and dot-directories, so operator archives under the ignored `backups/`
# directory are scanned too. One of those files imported a vendor chunk the archive never
# contained and failed the whole run with ERR_MODULE_NOT_FOUND; another passed silently and
# inflated the count. Naming the files from `git ls-files` makes the run reproducible and
# matches the list `node scripts/pi-doc-numbers.mjs` reports.
#
# Usage: bash scripts/run-tests.sh [extra node --test flags]
#
# Wall time: no single file dominates any more (the Restic backup/rollback gate file, which
# initialised a repository per case and took ≈323 s, was removed on 2026-11-22). The suite now
# finishes in a few tens of seconds; still wrap this entry point in `timeout 600`: a run cut off
# by the timeout is a failed run, not a smaller one.
#
# The list below is `git ls-files`, so a test file that is added or deleted changes the suite
# without editing this script; docs/pi-upgrade.md quotes the same list and the case counts.
#
# A flag that hides cases is refused: this script is the acceptance command, and a run that
# executed nothing must not look green. `NODE_OPTIONS=--test-name-pattern=review-probe-no-match
# bash scripts/run-tests.sh` printed `8/8` and exited 0 - with no matching case Node reports each
# FILE as one passing case, so the totals described 8 files that ran zero cases. `--test-only` is
# the same shape (`only`-marked cases run, everything else is skipped, and with none marked
# nothing runs), and `--test-skip-pattern` is a filter pointed the other way. The filter flags are
# therefore rejected here instead of being forwarded; to run a subset, name the files or add a
# second explicit entry point, and do not quote its number as the suite's.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

# Match the flag spelling independently of shell/Node quoting. NODE_OPTIONS has its own
# double-quote grammar; a whitespace-only shell match missed quoted options entirely.
for hidden in --test-name-pattern --test-skip-pattern --test-only --test-shard --test-rerun-failures --experimental-test-tag-filter --help --version; do
  for source in "NODE_OPTIONS=${NODE_OPTIONS:-}" "arguments=$*"; do
    # Node joins quoted option fragments; strip quoting before checking the spelling.
    normalised=${source#*=}
    normalised=${normalised//\"/}
    normalised=${normalised//\\/}
    case "$normalised" in
      *"$hidden"*)
        echo "run-tests: $hidden (from ${source%%=*}) hides test cases, so a green run would" >&2
        echo "run-tests: not mean the suite passed; refusing to run. Name the files instead." >&2
        exit 2
        ;;
    esac
  done
done

# Fail closed for new Node modes too: an unknown flag may exit before tests execute.
# Keep the acceptance entry point small; use node directly for other diagnostic options.
case "${NODE_OPTIONS:-}" in
  ''|--no-experimental-strip-types) ;;
  *) echo 'run-tests: unsupported NODE_OPTIONS may hide tests (hides test cases); refusing to run.' >&2; exit 2 ;;
esac
for option in "$@"; do
  case "$option" in
    --test-reporter=tap|--test-reporter=spec|--no-experimental-strip-types) ;;
    *) echo "run-tests: unsupported argument $option may hide tests (hides test cases); refusing to run." >&2; exit 2 ;;
  esac
done

# Node uses this private variable to identify child test workers; inheriting it skips run().
if [ -n "${NODE_TEST_CONTEXT:-}" ]; then
  echo 'run-tests: NODE_TEST_CONTEXT hides test cases; refusing to run.' >&2
  exit 2
fi

mapfile -t files < <(git ls-files -- '*.test.mjs' | sort)
if [ "${#files[@]}" -eq 0 ]; then
  echo "run-tests: git ls-files found no *.test.mjs; nothing to run" >&2
  exit 1
fi

echo "run-tests: ${#files[@]} tracked test file(s)"
printf '  %s\n' "${files[@]}"
mkdir -p "$HOME/tmp"
log=$(mktemp "$HOME/tmp/pi-tests.XXXXXX")
trap 'rm -f "$log"' EXIT
node --test "$@" "${files[@]}" | tee "$log"
# Both supported reporters print the executed case count. No summary (or zero) fails closed.
# A TTY turns on ANSI colour, which would defeat the anchored match below.
if ! sed -e 's/\x1b\[[0-9;]*m//g' "$log" | grep -Eq '^(#|ℹ) tests [1-9][0-9]*$'; then
  echo 'run-tests: no nonzero test summary; refusing a zero-case green run.' >&2
  exit 1
fi
