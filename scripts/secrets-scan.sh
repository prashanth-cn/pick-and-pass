#!/usr/bin/env bash
# Scan the tracked files and the whole history (git log -p --all) for secret-shaped strings.
#
#   scripts/secrets-scan.sh     run in a repo; prints the hits as file:line (never the matched text) and exits 1, or prints
#                               `secrets-scan: clean` and exits 0 (2 when git itself fails)
set -u

PATTERNS=(
  -e '-----BEGIN [A-Z ]*PRIVATE KEY( BLOCK)?-----'
  -e 'sk-ant-[A-Za-z0-9_-]{20,}'
  -e 'sk-(proj-)?[A-Za-z0-9_-]{32,}'
  -e 'gh[pousr]_[A-Za-z0-9]{30,}'
  -e 'github_pat_[A-Za-z0-9_]{22,}'
  -e '(AKIA|ASIA)[0-9A-Z]{16}'
  -e 'xox[baprs]-[A-Za-z0-9-]{10,}'
  -e 'AIza[0-9A-Za-z_-]{35}'
  -e 'GOCSPX-[A-Za-z0-9_-]{28}'
  -e 'npm_[A-Za-z0-9]{36}'
)

git rev-parse --git-dir >/dev/null 2>&1 || { echo "secrets-scan: not a git repo" >&2; exit 2; }
found=0

tree=$(git grep -nIE "${PATTERNS[@]}" 2>&1); rc=$?
if [ "$rc" -eq 0 ]; then
  found=1
  echo "secrets-scan: hits in tracked files"
  printf '%s\n' "$tree" | awk -F: '{print $1 ":" $2 ": (match hidden)"}'
elif [ "$rc" -ne 1 ]; then
  echo "secrets-scan: git grep failed" >&2
  exit 2
fi

staged=$(git grep --cached -nIE "${PATTERNS[@]}" 2>&1); rc=$?
if [ "$rc" -eq 0 ]; then
  found=1
  echo "secrets-scan: hits in staged files"
  printf '%s\n' "$staged" | awk -F: '{print $1 ":" $2 ": (match hidden)"}'
elif [ "$rc" -ne 1 ]; then
  echo "secrets-scan: git grep --cached failed" >&2
  exit 2
fi

# A repo with no commits has no history to scan.
if git rev-parse --verify -q HEAD >/dev/null; then
  # Through a file, not a pipe: a failing git must exit 2, not read as "no hits".
  log=$(mktemp) || exit 2
  trap 'rm -f "$log"' EXIT INT TERM
  git log -p -m --all >"$log" 2>/dev/null || { echo "secrets-scan: git log failed" >&2; exit 2; }
  hist=$(grep -anE "${PATTERNS[@]}" -- "$log"); rc=$?
  if [ "$rc" -eq 0 ]; then
    found=1
    echo "secrets-scan: hits in history (git log -p --all output line numbers)"
    printf '%s\n' "$hist" | awk -F: '{print "history line " $1 ": (match hidden)"}'
  elif [ "$rc" -ne 1 ]; then
    echo "secrets-scan: history scan failed" >&2
    exit 2
  fi
fi

if [ "$found" -eq 1 ]; then exit 1; fi
echo "secrets-scan: clean"
