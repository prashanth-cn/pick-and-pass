#!/usr/bin/env bash
# Review a feature branch in the main folder: merge feat/<feature> into release/<feature>, run the
# project's check steps, and write a summary that `scripts/land.sh` reads.
#
#   scripts/review.sh <feature>            review feat/<feature> (run it in the main folder, on main)
#   scripts/review.sh <feature> --reuse    rebuild an existing release/<feature> from main (refused
#                                          when it holds commits that are in neither main nor feat)
#   scripts/review.sh <feature> --dry-run  only print the steps and git commands; change nothing
#   scripts/review.sh --status <feature>   print the current summary
#
# Steps: .config/review-steps, one `name: command` per line. Blank lines and # lines are ignored.
# Names match [a-z0-9_-]+ and are unique. Each command runs through `bash -c` from the repo root.
# Without the file the steps are:
#   build: cargo build --workspace
#   clippy: just lint
#   tests: just test --no-fail-fast
# The file replaces the defaults completely. Put the build first: it is the gate, and when it
# fails every later step is SKIP. Later failures do not stop the run, so one round trip shows
# every finding. The line `@clean-on: <path> [<path>...]` names the paths that make `land` run a
# full clean (default: Cargo.lock). A command may print `REVIEW-NOTE: <text>`; the summary copies
# each one as `note: <text>`. CARGO_INCREMENTAL=0 is set for every step.
#
# Text to check: the optional line `@text-paths: <path> [<path>...]` (folders or files, like
# @clean-on) turns on a scan for user-visible text. Without it nothing changes. With it, the added
# lines of `git diff -U0 main...release/<feature> -- <paths>` are searched for double-quoted
# string literals that look like text for people: the string holds two words of letters (a letter
# run, a space or tab, another letter run; escapes like \" and \n count as spaces). Added Rust doc
# lines (a line that starts with /// or //!, but not ////) are listed too when the text after the
# marker holds such a pair; the whole trimmed line is printed and no literal inside it is scanned.
# Skipped: lines that hold only a plain // comment, `#[...]` and `#![...]` attributes, doc lines
# with no such pair (such as "/// x"), and strings with no such pair, such as "{}", "a_b" and
# "foo::bar". Raw strings (r"..."), multi-line strings and a "//" after code are not handled, and
# false positives are fine. Each match goes into the summary as
# `text-check: <file>:<line>: <literal or doc line>`
# (a literal is a "…", '…' or `…` string holding two words)
# (the line is the new file's; duplicates are dropped; after 200 lines one `text-check: … <n> more`
# line follows) and the count is printed. The reviewer then writes
# <state>/text-verdicts.txt (see scripts/land.sh), and `land` refuses without it.
#
# State: <git-common-dir>/flow-review/<feature>/ (never tracked): summary.txt, one log per step, and
# a lock file. A real run deletes the old summary.txt and text-verdicts.txt, after taking the lock and before any check, so a
# refused run leaves no summary. A failed review keeps it and deletes release/<feature>; a passing one keeps both for
# `land`. The folder is back on main when the script ends, pass or fail.
# Output ends with `REVIEW PASS feature=<f>` or `REVIEW FAIL feature=<f>`; the exit code is 0 or 1.
# Branches: main is the base, feat/<feature> the builder branch, release/<feature> the review branch.
# Needs: git (cargo only when Cargo.toml exists; just, when a step command starts with `just`), and jq or python3.
set -euo pipefail

feature=""
reuse=false
dry=false
status=false
while [ $# -gt 0 ]; do
    case "$1" in
    --reuse) reuse=true ;;
    --dry-run) dry=true ;;
    --status) status=true ;;
    -h | --help)
        sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'
        exit 0
        ;;
    -*)
        echo "review: unknown option $1 (try --help)" >&2
        exit 2
        ;;
    *)
        [ -z "$feature" ] || { echo "review: one feature name only" >&2; exit 2; }
        feature=$1
        ;;
    esac
    shift
done

die() {
    echo "review: $*" >&2
    exit 1
}

[ -n "$feature" ] || die "usage: scripts/review.sh <feature> [--reuse] [--dry-run] | --status <feature>"
case "$feature" in
*/* | .* | *' '*) die "feature name must be a plain name, like diff-wrap" ;;
build) die "'build' is reserved for the shared builder folder" ;;
esac
command -v git >/dev/null || die "missing tool: git"
root=$(git rev-parse --show-toplevel)
cd "$root"
common=$(cd "$(git rev-parse --git-common-dir)" && pwd)
state="$common/flow-review/$feature"
summary="$state/summary.txt"
rel="release/$feature"

if $status; then
    [ -f "$summary" ] || die "no summary for $feature (run just review $feature)"
    cat "$summary"
    exit 0
fi

locked=false
created=false
if ! $dry; then
    # The lock comes first: a run refused because another review is live must not delete its summary.
    mkdir -p "$state"
    if ! ( set -o noclobber; echo $$ >"$state/lock" ) 2>/dev/null; then
        pid=$(cat "$state/lock" 2>/dev/null || true)
        if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
            die "another review of $feature is running (pid $pid)"
        fi
        rm -f "$state/lock"
        ( set -o noclobber; echo $$ >"$state/lock" ) 2>/dev/null || die "another review of $feature started at the same time"
    fi
    locked=true
    trap 'rm -f "$state/lock"' EXIT
    # A refused run leaves the old summary alone; this one drops it and the text verdicts before any check.
    rm -f "$summary" "$state/text-verdicts.txt"
    # Keep a pre-commit hook that refuses commits on release/* in the main folder (lessons.md).
    hook_dir=$(git config --path core.hooksPath 2>/dev/null || echo "$common/hooks")
    hook="$hook_dir/pre-commit"
    marker="# flow-review-release-guard"
    if [ ! -e "$hook" ] || grep -qF "$marker" "$hook" 2>/dev/null; then
        mkdir -p "$hook_dir"
        cat >"$hook" <<'EOF'
#!/usr/bin/env bash
# flow-review-release-guard: installed by scripts/review.sh
branch=$(git symbolic-ref -q --short HEAD 2>/dev/null || true)
case "$branch" in
release/*)
    if [ "$(cd "$(git rev-parse --git-dir)" && pwd)" = "$(cd "$(git rev-parse --git-common-dir)" && pwd)" ]; then
        echo "pre-commit: refusing to commit on $branch in the main folder (a review is using it)" >&2
        exit 1
    fi
    ;;
esac
EOF
        chmod +x "$hook"
    fi
fi

# --- 1. preconditions ---
here=$(git rev-parse --abbrev-ref HEAD)
[ "$here" = main ] || die "main folder is on '$here', not main (switch it first; review never switches for you)"
[ -z "$(git status --porcelain)" ] || die "main folder has uncommitted changes (commit or stash them)"
git show-ref --verify --quiet "refs/heads/feat/$feature" || die "no branch feat/$feature"
if [ -f Cargo.toml ]; then command -v cargo >/dev/null || die "missing tool: cargo"; fi

# --- 2. the steps ---
default_steps='build: cargo build --workspace
clippy: just lint
tests: just test --no-fail-fast'
steps_file=.config/review-steps
if [ -f "$steps_file" ]; then
    steps_text=$(cat "$steps_file")
    steps_src=$steps_file
else
    steps_text=$default_steps
    steps_src="built-in default"
fi
names=()
cmds=()
clean_on=Cargo.lock
text_paths=""
n=0
while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    l=${line#"${line%%[![:space:]]*}"}
    case "$l" in
    '' | '#'*) continue ;;
    '@clean-on:'*)
        paths=${l#@clean-on:}
        set -f
        # shellcheck disable=SC2086
        set -- $paths
        set +f
        [ $# -gt 0 ] || die "bad line $n in $steps_file"
        clean_on="$*"
        ;;
    '@text-paths:'*)
        paths=${l#@text-paths:}
        set -f
        # shellcheck disable=SC2086
        set -- $paths
        set +f
        [ $# -gt 0 ] || die "bad line $n in $steps_file"
        text_paths="$*"
        ;;
    *)
        name=${l%%: *}
        cmd=${l#*: }
        if [ "$name" = "$l" ] || ! [[ $name =~ ^[a-z0-9_-]+$ ]] || [ -z "${cmd//[[:space:]]/}" ]; then
            die "bad line $n in $steps_file"
        fi
        i=0
        while [ $i -lt ${#names[@]} ]; do
            [ "${names[$i]}" != "$name" ] || die "bad line $n in $steps_file"
            i=$((i + 1))
        done
        names+=("$name")
        cmds+=("$cmd")
        ;;
    esac
done <<<"$steps_text"
count=${#names[@]}
[ "$count" -gt 0 ] || die "no steps in $steps_file"
i=0
while [ $i -lt "$count" ]; do
    if [ "${cmds[$i]%% *}" = just ]; then
        command -v just >/dev/null || die "missing tool: just"
    fi
    i=$((i + 1))
done

# --- 3. an existing release branch ---
have_old=false
if git show-ref --verify --quiet "refs/heads/$rel"; then
    $reuse || die "$rel exists (a review is in flight or was not landed); use --reuse to rebuild it from main, or git branch -D it"
    [ -z "$(git rev-list --no-merges "$rel" ^main "^feat/$feature")" ] ||
        die "$rel has commits that are in neither main nor feat/$feature; refusing to delete it"
    have_old=true
fi

if $dry; then
    echo "steps (from $steps_src):"
    i=0
    while [ $i -lt "$count" ]; do
        echo "  ${names[$i]}: ${cmds[$i]}"
        i=$((i + 1))
    done
    echo "full clean when these paths change: $clean_on"
    if [ -n "$text_paths" ]; then echo "text check on added lines in: $text_paths"; fi
    if $have_old; then echo "+ git branch -D $rel"; fi
    echo "+ git switch -c $rel main"
    echo "+ git merge -S --no-ff --no-edit -m \"Merge branch 'feat/$feature' into $rel\" feat/$feature"
    i=0
    while [ $i -lt "$count" ]; do
        echo "+ bash -c '${cmds[$i]}'  (log: $state/${names[$i]}.log)"
        i=$((i + 1))
    done
    echo "+ git switch main"
    echo "(dry run: nothing was changed)"
    exit 0
fi

# --- state, lock, exit handling ---
mkdir -p "$state"
overall=RUNNING
step_lines=""
started=$(date -u +%FT%TZ)

cleanup() {
    local rc=$?
    trap - EXIT INT TERM
    if [ "$locked" = true ]; then rm -f "$state/lock"; fi
    if [ "$created" = true ]; then
        local cur
        cur=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)
        if [ "$cur" != main ] && ! git switch -q main >/dev/null 2>&1; then
            echo "review: could not return to main, folder is on $cur" >&2
            [ $rc -ne 0 ] || rc=1
        elif [ "$overall" = FAIL ] || [ $rc -ne 0 ]; then
            if [ -f "$summary" ]; then
                sed 's/^overall: RUNNING/overall: FAIL/' "$summary" >"$summary.tmp" && mv "$summary.tmp" "$summary"
            fi
            git branch -D -q "$rel" >/dev/null 2>&1 || true
        fi
    fi
    exit $rc
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# --- summary writer ---
tdir=""
tdir_done=false
target_dir() { # print cargo's target folder, or nothing
    if ! $tdir_done; then
        tdir_done=true
        local meta
        meta=$(cargo metadata --no-deps --format-version 1 2>/dev/null) || meta=""
        if [ -z "$meta" ]; then
            :
        elif command -v jq >/dev/null; then
            tdir=$(jq -r .target_directory <<<"$meta" 2>/dev/null) || tdir=""
        elif command -v python3 >/dev/null; then
            tdir=$(python3 -I -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])' <<<"$meta" 2>/dev/null) || tdir=""
        fi
    fi
    printf '%s' "$tdir"
}
target_size() {
    local d
    d=$(target_dir)
    if [ -z "$d" ]; then
        echo unknown
    elif [ -d "$d" ]; then
        du -sh "$d" 2>/dev/null | cut -f1
    else
        echo none
    fi
}
over_4g() { # true when a du -sh size like 4.2G or 1.1T is over 4G
    case "$1" in
    *T) return 0 ;;
    *G) awk -v n="${1%G}" 'BEGIN { exit !(n + 0 > 4) }' ;;
    *) return 1 ;;
    esac
}
write_summary() {
    local all="" k out notes ns failing ts
    k=0
    while [ $k -lt "$count" ]; do
        if [ -f "$state/${names[$k]}.log" ]; then all="$all$(cat "$state/${names[$k]}.log")"$'\n'; fi
        k=$((k + 1))
    done
    notes=$(printf '%s\n' "$all" | sed -n 's/^REVIEW-NOTE: *//p')
    ns=$(printf '%s\n' "$all" | awk '/Summary \[/ { sub(/^ +/, ""); printf "%s%s", (c++ ? " | " : ""), $0 }')
    failing=$(printf '%s\n' "$all" | sed -n -e 's/^ *FAIL \[[^]]*\] *//p' -e 's/^test \(.*\) \.\.\. FAILED$/\1/p' | sort -u)
    ts=$(target_size)
    out="$summary.tmp"
    {
        echo "flow-review-summary: 1"
        echo "feature: $feature"
        echo "main_sha: $main_sha"
        echo "feat_sha: $feat_sha"
        echo "release_branch: $rel"
        echo "release_sha: $release_sha"
        echo "full_clean: $full_clean"
        echo "full_clean_paths: $full_clean_paths"
        echo "started: $started"
        printf '%s' "$step_lines"
        if [ -n "$text_lines" ]; then printf '%s\n' "$text_lines"; fi
        if [ -n "$notes" ]; then printf '%s\n' "$notes" | sed 's/^/note: /'; else echo "note: none"; fi
        echo "nextest: ${ns:-none}"
        if [ -n "$failing" ]; then printf '%s\n' "$failing" | sed 's/^/failing: /'; else echo "failing: none"; fi
        echo "target_size: $ts"
        if over_4g "$ts"; then echo "hint: target/ over 4G, run just clean --all"; fi
        echo "overall: $overall"
    } >"$out"
    mv "$out" "$summary"
}

# --- 4. the release branch ---
main_sha=$(git rev-parse main)
feat_sha=$(git rev-parse "feat/$feature")
release_sha=""
full_clean=no
full_clean_paths=none
rm -f "$state"/*.log "$summary"
if $have_old; then git branch -D -q "$rel"; fi
git switch -q -c "$rel" main
created=true
if ! git merge -S --no-ff --no-edit -m "Merge branch 'feat/$feature' into $rel" "feat/$feature" >"$state/merge.log" 2>&1; then
    files=$(git diff --name-only --diff-filter=U | tr '\n' ' ')
    files=${files% }
    git merge --abort >/dev/null 2>&1 || true
    die "merge conflict in: ${files:-unknown files}. Rebase or merge main into feat/$feature in .worktrees/build, then rerun"
fi
release_sha=$(git rev-parse HEAD)
set -f
# shellcheck disable=SC2086
changed=$(git diff --name-only "$main_sha" "$release_sha" -- $clean_on)
set +f
if [ -n "$changed" ]; then
    full_clean=yes
    full_clean_paths=$(printf '%s\n' "$changed" | tr '\n' ' ')
    full_clean_paths=${full_clean_paths% }
fi

# --- text to check ---
text_lines=""
if [ -n "$text_paths" ]; then
    set -f
    # shellcheck disable=SC2086
    found=$(git diff -U0 "$main_sha...$release_sha" -- $text_paths | awk '
        /^diff --git/ { inh = 0; next }
        !inh && /^\+\+\+ / { f = $0; sub(/^\+\+\+ (b\/)?/, "", f); next }
        /^@@/ { s = $0; sub(/^@@ -[0-9,]+ \+/, "", s); sub(/[ ,].*/, "", s); ln = s - 1; inh = 1; next }
        inh && /^\+/ {
            ln++
            rest = substr($0, 2)
            t = rest
            sub(/^[ \t]+/, "", t)
            if (t ~ /^\/\/[\/!]/ && t !~ /^\/\/\/\//) {
                d = substr(t, 4)
                gsub(/\\./, " ", d)
                if (d ~ /[A-Za-z]+[ \t]+[A-Za-z]/) print "text-check: " f ":" ln ": " t
                next
            }
            if (t ~ /^\/\// || t ~ /^#!?\[/) next
            while (match(rest, /"([^"\\]|\\.)*"|\047([^\047\\]|\\.)*\047|`([^`\\]|\\.)*`/)) {
                lit = substr(rest, RSTART, RLENGTH)
                rest = substr(rest, RSTART + RLENGTH)
                inner = lit
                gsub(/\\./, " ", inner)
                if (inner ~ /[A-Za-z]+[ \t]+[A-Za-z]/) print "text-check: " f ":" ln ": " lit
            }
        }' | awk '!seen[$0]++') || found=""
    set +f
    if [ -n "$found" ]; then
        text_total=$(printf '%s\n' "$found" | wc -l | tr -d ' ')
        text_lines=$(printf '%s\n' "$found" | head -n 200)
        if [ "$text_total" -gt 200 ]; then
            text_lines="$text_lines"$'\n'"text-check: … $((text_total - 200)) more"
        fi
    else
        text_total=0
    fi
    echo "text-check: $text_total string(s) or doc line(s) to verify"
fi

# --- 5. run the steps ---
export CARGO_INCREMENTAL=0
write_summary
gate_ok=true
any_fail=false
i=0
while [ $i -lt "$count" ]; do
    name=${names[$i]}
    if $gate_ok; then
        SECONDS=0
        if bash -c "${cmds[$i]}" </dev/null >"$state/$name.log" 2>&1; then rc=0; else rc=$?; fi
        secs=$SECONDS
        if [ $rc -eq 0 ]; then
            line="step $name: PASS ${secs}s rc=0 log=$name.log"
        else
            line="step $name: FAIL ${secs}s rc=$rc log=$name.log"
            any_fail=true
            if [ $i -eq 0 ]; then gate_ok=false; fi
        fi
        # node --test prints "ℹ tests N", "ℹ pass N", "ℹ fail N": copy them, so counts come from the log.
        counts=$(awk '/^ℹ (tests|pass|fail) [0-9]+$/ { printf " %s=%s", $2, $3 }' "$state/$name.log")
        line="$line$counts"
    else
        line="step $name: SKIP 0s rc=- log=-"
    fi
    echo "$line"
    step_lines="${step_lines}${line}"$'\n'
    write_summary
    i=$((i + 1))
done

if $any_fail; then overall=FAIL; else overall=PASS; fi
write_summary
echo "summary: $summary"
cat "$summary"
echo "REVIEW $overall feature=$feature"
[ "$overall" = PASS ] || exit 1
