# Project tasks. Run `just` to list them. Recipes run in bash; arguments after a recipe name pass through.

set shell := ["bash", "-cu"]
set positional-arguments

# List the recipes
default:
    @just --list --unsorted

# --- develop ---

# Once: check prerequisites, install npm dev dependencies and Playwright Chromium (cross-platform)
setup *args:
    node scripts/setup.mjs "$@"

# Format the code
fmt:
    npx biome format --write .

# Lint the code
lint:
    npx biome ci .

# Render extension/icons/*.png and mod/.claude-plugin/icon.png from the SVG sources
icons:
    node scripts/icons.mjs

# Unit tests (logic)
test:
    node --test 'tests/unit/**/*.test.mjs'

# DOM tests (Playwright Chromium pages)
test-dom:
    node --test --test-timeout=60000 'tests/dom/**/*.test.mjs'

# End-to-end tests (Chromium with the extension loaded)
e2e:
    node --test --test-timeout=120000 'tests/e2e/**/*.test.mjs'

# Everything a commit needs: format and lint check, then all three test suites
check:
    npx biome ci . && just test && just test-dom && just e2e

# Copy the bridge to the OS app folder, register the native messaging host, print the setup steps (owner only; builders never run this)
install:
    node bridge/install.mjs

# Set one version in the manifest, plugin, marketplace and package.json
bump *args:
    node scripts/bump.mjs "$@"

# Build the store zip (no manifest key)
package:
    node scripts/package.mjs

# Run the local release workflow (bump, check, package, signed tag, GitHub Release, npm, CWS API)
release *args:
    node scripts/release.mjs "$@"

# Remove the native messaging host, the bridge copy and the Claude Code mod (owner only)
uninstall:
    node bridge/uninstall.mjs

# Check the real rex adapter in a throwaway Rex session (owner or main session only)
smoke-rex:
    node tests/smoke/rex.mjs

# Send a test line to a Claude Code session with the mod (owner or main session only)
smoke-mod *args:
    node tests/smoke/mod.mjs "$@"

# Copy a test message to the clipboard and bring Claude desktop to front (owner only)
smoke-desktop:
    node tests/smoke/desktop.mjs

# Print a command that starts Claude through bridge/launch.mjs; paste it in a terminal (owner only)
smoke-launch:
    node tests/smoke/launch.mjs

# Remove test output (the land step calls this with --all after a lock file change)
clean *args:
    rm -rf test-results

# --- build and review flow ---

# Review feat/<f> in the main folder: merge into release/<f>, run .config/review-steps (--reuse, --dry-run, --status)
review *args:
    scripts/review.sh "$@"

# Land a reviewed release/<f> into main, tidy branches and worktrees, clean (--dry-run)
land *args:
    scripts/land.sh "$@"

# Branch feat/<f> from main in the shared builder folder .worktrees/build (--own, --base, --after, --resume, --no-seed, --dry-run)
worktree *args:
    scripts/worktree.sh "$@"
