#!/usr/bin/env bash
# Land a reviewed release/<feature> into main, then tidy up.
#
#   scripts/land.sh <feature>            merge release/<feature> into main (--no-ff), free the builder
#                                        folder, delete the feature's branches, clean, drop the state
#   scripts/land.sh <feature> --dry-run  only print what it would do (the refusals still apply)
#
# Run it in the main folder, on main, after `scripts/review.sh <feature>` said PASS. It refuses when
# the tree is dirty, the review is missing or did not pass, or main or release/<feature> moved since
# the review (rerun `just review <feature> --reuse`); main moving by commits that touch only tasks/
# files is accepted when release/<feature> still merges cleanly. It also refuses when the summary has
# `text-check: <file>:<line>: <literal>` lines (the project's `@text-paths` found user-visible
# text, see scripts/review.sh) unless <git-common-dir>/flow-review/<feature>/text-verdicts.txt,
# which the reviewer writes, has for each `<file>:<line>` one line `ok <file>:<line>` or
# `fix <file>:<line> <reason>`. A missing location or any `fix` line refuses, and the refusal
# names each one. Summaries without text-check lines are not affected. Then, in order:
#   1. git merge --no-ff release/<feature>
#   2. if .worktrees/build is on feat/<feature>, detach it at main; an --own folder
#      .worktrees/<feature> is removed (refused up front when it has uncommitted changes)
#   3. git branch -d release/<feature> and feat/<feature> (a refusal is reported, not fatal)
#   4. `just clean --all` when the review's summary says full_clean: yes, else `just clean`
#   5. delete <git-common-dir>/flow-review/<feature>/
#   6. print `LANDED feature=<f>`, then run `just land-after <f>` when the project has that recipe
#      (its failure does not change this script's exit code), else print a generic NEXT line.
# Needs: git, just.
set -euo pipefail

feature=""
dry=false
while [ $# -gt 0 ]; do
    case "$1" in
    --dry-run) dry=true ;;
    -h | --help)
        sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'
        exit 0
        ;;
    -*)
        echo "land: unknown option $1 (try --help)" >&2
        exit 2
        ;;
    *)
        [ -z "$feature" ] || { echo "land: one feature name only" >&2; exit 2; }
        feature=$1
        ;;
    esac
    shift
done

die() {
    echo "land: $*" >&2
    exit 1
}
run() {
    echo "+ $*"
    $dry || "$@"
}

[ -n "$feature" ] || die "usage: scripts/land.sh <feature> [--dry-run]"
case "$feature" in
*/* | .* | *' '*) die "feature name must be a plain name, like diff-wrap" ;;
build) die "'build' is reserved for the shared builder folder" ;;
esac
for tool in git just; do
    command -v "$tool" >/dev/null || die "missing tool: $tool"
done
root=$(git rev-parse --show-toplevel)
cd "$root"
common=$(cd "$(git rev-parse --git-common-dir)" && pwd)
state="$common/flow-review/$feature"
summary="$state/summary.txt"
rel="release/$feature"
own=".worktrees/$feature"

val() { # the value of summary key $1
    awk -v k="$1:" 'index($0, k) == 1 { print substr($0, length(k) + 2); exit }' "$summary"
}

[ -z "$(git status --porcelain)" ] || die "main folder has uncommitted changes"
here=$(git rev-parse --abbrev-ref HEAD)
[ "$here" = main ] || die "main folder is on '$here'. Run git switch main"
[ -f "$summary" ] || die "no review summary for $feature (run just review $feature)"
overall=$(val overall)
[ "$overall" = PASS ] || die "last review of $feature was $overall (see $summary)"
release_now=$(git rev-parse -q --verify "refs/heads/$rel" || true)
release_then=$(val release_sha)
if [ -n "$release_now" ] && [ "$release_now" != "$release_then" ]; then
    die "$rel is at $release_now, review tested $release_then. Run just review $feature --reuse"
fi
# The builder may commit fixes after the review started; the release branch would not have them.
feat_now=$(git rev-parse -q --verify "refs/heads/feat/$feature" || true)
feat_then=$(val feat_sha)
if [ -n "$feat_now" ] && [ "$feat_now" != "$feat_then" ]; then
    die "feat/$feature is at $feat_now, review tested $feat_then. Run just review $feature --reuse"
fi
main_now=$(git rev-parse main)
main_then=$(val main_sha)
[ -n "$release_now" ] || die "$rel is gone"
if [ "$main_now" != "$main_then" ]; then
    # Bookkeeping commits (only under tasks/) do not need a re-review, if the release still merges.
    moved_by=""
    if git merge-base --is-ancestor "$main_then" "$main_now" 2>/dev/null &&
        ! git diff --name-only "$main_then" "$main_now" | grep -qv '^tasks/'; then
        moved_by=$(git rev-list --count "$main_then..$main_now")
    fi
    [ -n "$moved_by" ] || die "main moved since the review ($main_now vs $main_then). Run just review $feature --reuse"
    git merge-tree --write-tree "$main_now" "$rel" >/dev/null 2>&1 ||
        die "$rel no longer merges cleanly into main; run just review $feature --reuse"
    echo "land: main moved by tasks/ bookkeeping only ($moved_by commits); landing without a re-review"
fi
# Checked before the merge, so a refusal never leaves a half-landed feature.
if [ -e "$own" ] && [ -n "$(git -C "$own" status --porcelain)" ]; then
    die "$own has uncommitted changes"
fi
if [ -d .worktrees ]; then
    for wt in .worktrees/*; do
        [ -e "$wt" ] || continue
        [ "$wt" = "$own" ] && continue
        if [ "$(git -C "$wt" symbolic-ref -q --short HEAD 2>/dev/null || true)" = "feat/$feature" ] &&
            [ -n "$(git -C "$wt" status --porcelain)" ]; then
            die "$wt has uncommitted changes"
        fi
    done
fi
# Text to check: every location the review listed needs an `ok` from the reviewer.
locs=$(sed -n 's/^text-check: \([^ ]*:[0-9][0-9]*\): .*/\1/p' "$summary")
if [ -n "$locs" ]; then
    verdicts="$state/text-verdicts.txt"
    [ -f "$verdicts" ] || die "text to check: $state/text-verdicts.txt is missing (the reviewer writes 'ok <file>:<line>' or 'fix <file>:<line> <reason>' for each text-check line in the summary)"
    problems=""
    while IFS= read -r loc; do
        v=$(awk -v l="$loc" '$2 == l && ($1 == "ok" || $1 == "fix") { print $1; exit }' "$verdicts")
        case "$v" in
        ok) ;;
        fix) problems="$problems"$'\n'"  fix: $loc: $(awk -v l="$loc" '$1 == "fix" && $2 == l { $1 = ""; $2 = ""; sub(/^ +/, ""); print; exit }' "$verdicts")" ;;
        *) problems="$problems"$'\n'"  no verdict: $loc" ;;
        esac
    done <<<"$locs"
    [ -z "$problems" ] || die "text to check is not cleared in $verdicts:$problems"
fi
full_clean=$(val full_clean)
target_size=$(val target_size)

# 1. merge
run git merge -S --no-ff -m "Merge branch '$rel'" "$rel"

# 2. builder folder (detach any shared worktree checked out on feat/<feature>, e.g. build or fix)
if [ -d .worktrees ]; then
    for wt in .worktrees/*; do
        [ -e "$wt" ] || continue
        [ "$wt" = "$own" ] && continue
        built_on=$(git -C "$wt" symbolic-ref -q --short HEAD 2>/dev/null || true)
        if [ "$built_on" = "feat/$feature" ]; then
            run git -C "$wt" switch --detach main
        fi
    done
fi
if [ -e "$own" ]; then
    run git worktree remove "$own"
fi

# 3. branches
for b in "$rel" "feat/$feature"; do
    git show-ref --verify --quiet "refs/heads/$b" || continue
    echo "+ git branch -d $b"
    if ! $dry; then
        if err=$(git branch -d "$b" 2>&1); then
            echo "$err"
        else
            echo "land: $b not fully merged, kept"
            echo "$err"
        fi
    fi
done

# 4. clean
if [ "$full_clean" = yes ]; then
    if ! run just clean --all; then echo "land: just clean --all failed; the merge is done"; fi
else
    if ! run just clean; then echo "land: just clean failed; the merge is done"; fi
    case "$target_size" in
    *T) echo "note: target/ was over 4G, consider just clean --all" ;;
    *G)
        if awk -v n="${target_size%G}" 'BEGIN { exit !(n + 0 > 4) }'; then
            echo "note: target/ was over 4G, consider just clean --all"
        fi
        ;;
    esac
fi

# 5. state
run rm -rf "$state"

# 6. done, and the project's own checklist
if $dry; then
    echo "(dry run: nothing was changed)"
else
    echo "LANDED feature=$feature"
fi
recipes=$(just --summary 2>/dev/null || true)
case " $recipes " in
*" land-after "*)
    echo "+ just land-after $feature"
    if ! $dry; then
        if just land-after "$feature"; then :; else
            rc=$?
            echo "land: land-after failed (rc=$rc); the merge is done"
        fi
    fi
    ;;
*)
    echo "NEXT (manual): update tasks/todo.md and the plan; delete nothing else, the branches are already gone"
    ;;
esac
