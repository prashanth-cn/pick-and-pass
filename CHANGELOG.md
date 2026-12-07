# Changelog

All notable changes to this project are written here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-07

### Added
- **Chrome MV3 extension (`Pick and Pass`):** on-demand closed Shadow DOM picker (`Alt+Shift+C`) with viewport shimmer cue, element/region selection, arrow-key parent/child & SVG navigation, cross-frame picking, smart canvas/video object outlining, region handle adjustment, opt-in React 18/19, Vue, Svelte, Angular & Astro component stack + source `file:line` inspection (with safe redacted prop summaries in `context.json` and prompt preview badge), and opt-in Chart.js / Konva / lottie-web / D3 scene adapters.
- **Isolated prompt modal:** draggable, resizable extension iframe (unreadable by page scripts) with file attachments (button, drag-and-drop, paste), target/agent/model/effort selectors, native OS **Browse…** folder picker, local IndexedDB send history with resend and delete controls, and an Options page.
- **Zero-socket local bridge (`bridge/`):** Chrome Native Messaging stdio host with strict argv-only process spawning (`bridge/run.mjs`), private `0700`/`0600` pick staging and auto-sweep, sanitized structured logging, `npx pick-and-pass install [--configure-claude]` CLI (`bridge/cli.mjs`), in-extension bridge setup banner, and zero-bridge browser clipboard fallback.
- **Multi-agent & multi-terminal targets:**
  - Live Claude Code sessions via the `pick-and-pass` Claude Code mod (`mod/`).
  - Live Rex and Herdr panes running Claude Code, Codex, or Antigravity (`agy`).
  - New sessions for **Claude Code**, **Codex**, and **Antigravity (`agy`)** across 24 terminals on macOS, Linux (beta), and Windows (experimental).
  - Universal **Copy to clipboard** target on all platforms plus Claude desktop shortcuts on macOS.
- **Tooling & security:** automated unit, Playwright DOM, and Chromium e2e test suites, Biome formatting/linting, SVG-to-PNG icon renderer (`just icons`), Chrome Web Store zip packager (`just package`), and full security audit hardening.
