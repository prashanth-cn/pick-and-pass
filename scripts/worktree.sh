#!/usr/bin/env bash
# Make a builder worktree, with the dependencies already built.
#
#   scripts/worktree.sh <feature>            branch feat/<feature> from main in the shared builder
#                                            folder .worktrees/build (made on first use)
#   scripts/worktree.sh <feature> --own      a folder of its own, .worktrees/<feature> (parallel builders)
#   scripts/worktree.sh <feature> --base B   start from B instead of main
#   scripts/worktree.sh <feature> --after F  the folder may leave feat/F (clean, unmerged commits) for
#                                            review: use it when F is handed to `just review F`
#                                            (the new branch still starts from main; add
#                                            --base feat/F when <feature> builds on F)
#   scripts/worktree.sh <feature> --resume   switch the folder to the existing feat/<feature> (after a
#                                            review sent it back); add --after F for the branch it leaves
#   scripts/worktree.sh <feature> --no-seed  leave target/ empty (cold build)
#   scripts/worktree.sh <feature> --dry-run  only print what it would do
#
# Reuse: builders run one at a time, so by default they share .worktrees/build. Its target/ stays
# built between features, so only this repo's crates rebuild. Switching it to a new branch is
# refused if it has uncommitted changes, or if its current branch has commits that are not in
# the base yet (finish or merge that feature first, or pass --after to leave it for review). Nothing
# is ever reset or discarded. The first run also adds .worktrees/ to .git/info/exclude (local and
# untracked) so the folder never shows in `git status`.
#
# Seeding: the main folder's target/ is cloned into the new worktree's own target/ with a
# copy-on-write clone (APFS `cp -c`, or `cp --reflink=always` on Btrfs/XFS). The clone takes
# seconds and almost no disk until files change. Cargo reuses the built dependencies and rebuilds
# only this repo's crates (their paths differ). The worktree keeps a private target/, so parallel
# builders never overwrite each other's test binaries. Where the file system cannot clone, it
# leaves target/ empty rather than make a full copy. Package output (target/package) and cargo
# timing reports are not copied.
#
# Path dependencies: a Cargo.toml may point outside the repo (`path = "../atlas-rx"`). In the main
# folder that is a sibling repo; in .worktrees/build it would be .worktrees/atlas-rx, which does not
# exist, so every cargo command would fail there. After the folder is made or switched, the script
# reads `path = "..."` values from every tracked Cargo.toml (plain grep, no TOML parser) and, for each
# one that leaves the repo and exists, makes a relative symlink .worktrees/<name> -> ../../<name>
# when the folder's copy of the path lands directly in .worktrees/. A link already there and pointing
# the same way is kept; any other entry at that name is refused. A path of any other shape gets a
# warning (cargo will fail in the builder folder). A feature named like a linked path is refused for
# --own. If `ln -s` fails (no symlink rights), it warns and goes on. land.sh and review.sh never
# touch the links: `git worktree remove` and prune act only on registered worktree folders.
# The scan reads the manifests of the working tree (the folder the script runs in), not of $base.
# Trailing `# ...` comments are dropped, and double- and single-quoted paths both count.
# Cargo walks up from a linked path dependency, finds the root Cargo.toml and calls the dependency
# a stray workspace member, unless the root [workspace] has `exclude = [".worktrees"]`. When the
# script links a path dependency and that entry is missing, it warns (it never edits Cargo.toml).
# Also, `cargo fmt --all` reaches into path dependencies and fails through the link: name the
# packages instead (`cargo fmt --check -p a -p b`).
# Needs: git (cargo, and jq or python3, only when Cargo.toml exists).
set -euo pipefail

feature=""
base=main
after=""
resume=false
seed=true
own=false
dry=false
while [ $# -gt 0 ]; do
    case "$1" in
    --base)
        [ $# -ge 2 ] || { echo "worktree: --base needs a value" >&2; exit 2; }
        base=$2
        shift
        ;;
    --after)
        [ $# -ge 2 ] || { echo "worktree: --after needs a feature name" >&2; exit 2; }
        after=$2
        shift
        ;;
    --resume) resume=true ;;
    --no-seed) seed=false ;;
    --own) own=true ;;
    --dry-run) dry=true ;;
    -h | --help)
        sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'
        exit 0
        ;;
    -*)
        echo "worktree: unknown option $1 (try --help)" >&2
        exit 2
        ;;
    *)
        [ -z "$feature" ] || { echo "worktree: one feature name only" >&2; exit 2; }
        feature=$1
        ;;
    esac
    shift
done

die() {
    echo "worktree: $*" >&2
    exit 1
}
run() {
    echo "+ $*"
    $dry || "$@"
}
ensure_excluded() { # keep .worktrees/ out of git status, in the repo's local exclude file
    local common file
    common=$(cd "$(git rev-parse --git-common-dir)" && pwd)
    file="$common/info/exclude"
    mkdir -p "$common/info"
    if [ -s "$file" ] && [ -n "$(tail -c1 "$file")" ]; then printf '\n' >>"$file"; fi
    printf '%s\n' '.worktrees/' >>"$file"
}
target_dir() { # the target folder cargo uses in folder $1
    local meta
    meta=$(cd "$1" && cargo metadata --no-deps --format-version 1) || die "cargo metadata failed in $1"
    if command -v jq >/dev/null; then
        jq -r .target_directory <<<"$meta"
    elif command -v python3 >/dev/null; then
        python3 -I -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])' <<<"$meta"
    else
        die "needs jq or python3 to read cargo metadata"
    fi
}

walk() { # walk <folder> <path>: normalise <folder>/<path>; WUP = leading "..", WSTK = the rest, joined by /
    local c
    WUP=0
    WSTK=""
    while IFS= read -r c; do
        case "$c" in
        "" | .) ;;
        ..)
            if [ -n "$WSTK" ]; then
                case "$WSTK" in
                */*) WSTK=${WSTK%/*} ;;
                *) WSTK="" ;;
                esac
            else
                WUP=$((WUP + 1))
            fi
            ;;
        *) WSTK=${WSTK:+$WSTK/}$c ;;
        esac
    done <<<"$(printf '%s/%s\n' "$1" "$2" | tr / '\n')"
}
scan_path_deps() { # sets plinks ("name|relative link" lines) and pwarn (warning lines) from the tracked manifests
    local m md p t rel name
    plinks=""
    pwarn=""
    while IFS= read -r m; do
        case "$m" in Cargo.toml | */Cargo.toml) ;; *) continue ;; esac
        md=$(dirname "$m")
        while IFS= read -r p; do
            [ -n "$p" ] || continue
            t=$(cd "$root/$md/$p" 2>/dev/null && pwd -P) || continue
            case "$t" in "$rootp" | "$rootp"/*) continue ;; esac
            walk "$md" "$p"
            rel=$(printf '../%.0s' $(seq 1 $((WUP + 1))))$WSTK
            walk ".worktrees/folder/$md" "$p"
            case "$WSTK" in
            .worktrees/*/*) name="" ;;
            .worktrees/*) name=${WSTK#.worktrees/} ;;
            *) name="" ;;
            esac
            if [ "$WUP" -ne 0 ] || [ -z "$name" ]; then
                pwarn="$pwarn
worktree: warning: path dependency $p in $m can't be linked; cargo will fail in the builder folder"
            else
                plinks="$plinks
$name|$rel"
            fi
        done < <(sed 's/[[:space:]]#.*$//' "$root/$m" 2>/dev/null | grep -vE '^[[:space:]]*#' |
            grep -oE "(^|[^[:alnum:]_-])path[[:space:]]*=[[:space:]]*(\"[^\"]*\"|'[^']*')" |
            sed -E "s/^[^\"']*[\"']//; s/[\"']\$//")
    done < <(git ls-files '*Cargo.toml' 'Cargo.toml')
    plinks=$(printf '%s\n' "$plinks" | sed '/^$/d' | sort -u)
    pwarn=$(printf '%s\n' "$pwarn" | sed '/^$/d' | sort -u)
}
warn_exclude() { # warn when the root [workspace] does not exclude .worktrees
    [ -f Cargo.toml ] && grep -q '^\[workspace\]' Cargo.toml || return 0
    sed -n '/^\[workspace\]/,/^\[/p' Cargo.toml | grep -vE '^[[:space:]]*#' | tr '\n' ' ' |
        grep -qE 'exclude[[:space:]]*=[[:space:]]*\[[^]]*\.worktrees' && return 0
    echo 'worktree: warning: add exclude = [".worktrees"] to [workspace] in Cargo.toml, or cargo will treat linked path dependencies as stray members' >&2
}
link_path_deps() { # link_path_deps check|apply: link .worktrees/<name> for each outside path dependency
    local line name rel l
    while IFS= read -r line; do
        [ -n "$line" ] || continue
        name=${line%%|*}
        rel=${line#*|}
        l=".worktrees/$name"
        if [ -L "$l" ] && [ "$(readlink "$l")" = "$rel" ]; then
            continue
        elif [ -e "$l" ] || [ -L "$l" ]; then
            die "$l exists and is not a link to $rel"
        fi
        [ "$1" = apply ] || continue
        if ! { run mkdir -p .worktrees && run ln -s "$rel" "$l"; }; then
            echo "worktree: warning: could not link $l -> $rel; cargo will fail in the builder folder" >&2
        fi
    done <<<"$plinks"
    if [ "$1" = apply ]; then
        [ -z "$pwarn" ] || echo "$pwarn" >&2
        [ -z "$plinks" ] || warn_exclude
    fi
    return 0
}

[ -n "$feature" ] || die "usage: scripts/worktree.sh <feature> [--base B] [--own] [--after F] [--resume] [--no-seed] [--dry-run]"
case "$feature" in
*/* | .* | *' '*) die "feature name must be a plain name, like diff-wrap" ;;
build) die "'build' is reserved for the shared builder folder" ;;
esac
for tool in git; do
    command -v "$tool" >/dev/null || die "missing tool: $tool"
done
root=$(git rev-parse --show-toplevel)
cd "$root"
rootp=$(pwd -P)
plinks=""
pwarn=""
if [ -f Cargo.toml ]; then scan_path_deps; fi

branch="feat/$feature"
if $resume; then
    ! $own || die "--resume works only in the shared builder folder"
    git show-ref --verify --quiet "refs/heads/$branch" || die "no branch $branch to resume"
else
    ! git show-ref --verify --quiet "refs/heads/$branch" || die "branch $branch already exists"
fi
! $own || [ -z "$after" ] || die "--after works only in the shared builder folder"
git rev-parse --verify --quiet "$base^{commit}" >/dev/null || die "no such base: $base"
if $own; then
    case "
$plinks" in *"
$feature|"*) die "'$feature' is a linked path dependency in .worktrees/" ;; esac
    dir=".worktrees/$feature"
    [ -e "$dir" ] && die "$dir already exists"
else
    dir=".worktrees/build"
fi

if $resume && [ ! -e "$dir" ]; then
    die "no $dir to resume in (run without --resume first)"
fi

link_path_deps check

# .worktrees/ must not show in git status, or the review's clean-tree check trips on it.
if ! git check-ignore -q .worktrees/build; then
    run ensure_excluded
fi

if ! $own && [ -e "$dir" ]; then
    [ -z "$(git -C "$dir" status --porcelain)" ] || die "$dir has uncommitted changes; commit or finish them first"
    current=$(git -C "$dir" rev-parse HEAD)
    here=$(git -C "$dir" symbolic-ref -q --short HEAD || true)
    left=""
    if ! git merge-base --is-ancestor "$current" "$base"; then
        if [ -n "$after" ] && [ "$here" = "feat/$after" ]; then
            left="left feat/$after at $(git -C "$dir" rev-parse --short HEAD) for review; $branch starts from $base"
            if [ "$base" != "feat/$after" ]; then left="$left, not from feat/$after (pass --base feat/$after if $feature builds on $after)"; fi
        else
            die "$dir is on ${here:-a detached HEAD}, which has commits not in $base; merge or finish it first (or pass --after <feature> to leave it for review)"
        fi
    fi
    if $resume; then
        run git -C "$dir" switch "$branch"
        echo "resumed $dir on $branch (its target/ is kept)"
    else
        run git -C "$dir" switch -c "$branch" "$base"
        echo "reused $dir on $branch (its target/ is kept)"
    fi
    link_path_deps apply
    if [ -n "$left" ]; then echo "$left"; fi
    exit 0
fi

run git worktree add -b "$branch" "$dir" "$base"
link_path_deps apply

if [ ! -f Cargo.toml ]; then
    echo "no Cargo.toml: nothing to seed"
    exit 0
fi
if ! $seed; then
    echo "target/ left empty (--no-seed)"
    exit 0
fi

src=$(target_dir "$root")
if [ ! -d "$src" ]; then
    echo "nothing to seed: $src does not exist (the first build will be cold)"
    exit 0
fi
if $dry; then
    echo "+ clone $src -> $dir/target"
    exit 0
fi

dst=$(target_dir "$dir")
case "$dst" in
"$root/$dir"/*) ;;
*) die "cargo in $dir uses $dst, not a folder inside the worktree; not seeding (is CARGO_TARGET_DIR set?)" ;;
esac
[ -e "$dst" ] && die "$dst already exists"

case "$(uname -s)" in
Darwin) clone=(cp -c -R) ;;
Linux) clone=(cp -R --reflink=always) ;;
*) clone=() ;;
esac
if [ ${#clone[@]} -eq 0 ]; then
    echo "not seeding: no copy-on-write clone on $(uname -s) (the first build will be cold)"
    exit 0
fi

start=$(date +%s)
if "${clone[@]}" "$src" "$dst" 2>/dev/null; then
    rm -rf "$dst/package" "$dst/cargo-timings"
    echo "seeded $dst from $src in $(($(date +%s) - start)) s"
else
    rm -rf "$dst"
    echo "not seeding: this file system cannot clone (the first build will be cold)"
fi
