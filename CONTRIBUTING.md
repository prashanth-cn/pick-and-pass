# Contributing

## Setup

You need Node.js 22.2 or newer. [just](https://github.com/casey/just) is optional (`npm run ...` and `node scripts/setup.mjs` work on macOS, Linux, and Windows without `just`).

1. Run `node scripts/setup.mjs` (or `just setup` / `npm run setup`) to check prerequisites, install dev dependencies, and install Playwright Chromium. On a fresh Linux machine missing browser shared libraries, pass `--with-deps`.
2. Run `just check` (or `npm run check`) to confirm that lint and all test suites pass.

## Recipes

- `just default`: List the recipes
- `just setup`: Once: check prerequisites, install npm dev dependencies and Playwright Chromium (`node scripts/setup.mjs`; supports `--dry-run`, `--with-deps`, `--skip-playwright`, `--install-bridge`, `--check`)
- `just fmt`: Format the code
- `just lint`: Lint the code
- `just test`: Unit tests (logic)
- `just test-dom`: DOM tests (Playwright Chromium pages)
- `just e2e`: End-to-end tests (Chromium with the extension loaded)
- `just check`: Everything a commit needs: format and lint check, then all three test suites
- `just install`: Copy the bridge to the app folder of your OS (on macOS ~/Library/Application Support/pick-and-pass), register the native messaging host, print the setup steps (owner only; builders never run this)
- `just uninstall`: Remove the native messaging host, the bridge copy and the Claude Code mod (owner only)
- `just smoke-rex`: Check the real rex adapter in a throwaway Rex session (owner or main session only)
- `just smoke-mod`: Send a test line to a Claude Code session with the mod (owner or main session only)
- `just smoke-desktop`: Copy a test message to the clipboard and bring Claude desktop to front (owner only)
- `just smoke-launch`: Print a command that starts Claude through bridge/launch.mjs; paste it in a terminal (owner only)
- `just icons`: Render extension/icons/*.png and mod/.claude-plugin/icon.png from the SVG sources
- `just bump`: Set one version in the manifest, plugin, marketplace and package.json
- `just package`: Build the store zip (no manifest key)
- `just release`: Run the local release workflow (`node scripts/release.mjs`: bump, check, package, signed tag, GitHub Release, npm publish, Chrome Web Store API upload, local install; supports `--dry-run`, `--setup-cws`, `--skip-cws`, `--skip-npm`, `--skip-check`)
- `just clean`: Remove test output (the land step calls this with --all after a lock file change)
- `just review`: Review feat/<f> in the main folder: merge into release/<f>, run .config/review-steps (--reuse, --dry-run, --status)
- `just land`: Land a reviewed release/<f> into main, tidy branches and worktrees, clean (--dry-run)
- `just worktree`: Branch feat/<f> from main in the shared builder folder .worktrees/build (--own, --base, --after, --resume, --no-seed, --dry-run)

## Tests

- `tests/unit`: logic, run with `just test`.
- `tests/dom`: Playwright pages, run with `just test-dom`.
- `tests/e2e`: Chromium with the extension loaded and a fake `rex`, run with `just e2e`.
- `tests/fixtures`: pages and fakes the tests use.
- `tests/smoke`: owner only. Do not run these in CI.

## Rules

The laws in [CLAUDE.md](CLAUDE.md) apply to every change. Tests enforce several of them.

- One feature per branch. `just check` must pass.
- Sign every commit (`git commit -S`).
