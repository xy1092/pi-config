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
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

mapfile -t files < <(git ls-files -- '*.test.mjs' | sort)
if [ "${#files[@]}" -eq 0 ]; then
  echo "run-tests: git ls-files found no *.test.mjs; nothing to run" >&2
  exit 1
fi

echo "run-tests: ${#files[@]} tracked test file(s)"
printf '  %s\n' "${files[@]}"
exec node --test "$@" "${files[@]}"
