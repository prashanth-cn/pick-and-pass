<div align="center">
  <img src="https://raw.githubusercontent.com/prashanth-cn/pick-and-pass/main/extension/icons/icon-128.png" alt="Pick and Pass icon" width="88" height="88" />
  <h1>Pick and Pass</h1>
  <p>
    <strong>Point at any UI element on a web page, write a prompt, and pass its cropped screenshot, DOM/CSS context, and frontend component stack straight to your local coding agent.</strong>
  </p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-e27d5f?style=flat-square" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/Chrome-MV3%20(120%2B)-4285f4?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome MV3 120+" />
    <img src="https://img.shields.io/badge/Node.js-22.2%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22.2+" />
    <img src="https://img.shields.io/badge/OS-macOS%20%7C%20Linux%20%7C%20Windows-2f3542?style=flat-square" alt="macOS, Linux, Windows" />
    <img src="https://img.shields.io/badge/Bridge-Zero%20Sockets%20(Stdio)-16a34a?style=flat-square" alt="Zero Sockets Stdio Bridge" />
  </p>

  <p>
    <a href="#quick-install--setup">Quick Install</a> ·
    <a href="#highlights">Highlights</a> ·
    <a href="#targets">Targets</a> ·
    <a href="#security--privacy">Security</a> ·
    <a href="#developer-setup--commands">Dev Setup &amp; Commands</a> ·
    <a href="docs/architecture.md">Architecture</a>
  </p>
</div>

---

**Pick and Pass** bridges your browser and local coding agents—**Claude Code**, **Codex**, **Antigravity (`agy`)**, **Claude desktop**, or your **clipboard**—without opening a single network port. Press `Alt+Shift+C`, click an element or drag a region, type what you want changed in an isolated overlay, and let your agent jump directly to the exact component and file (`file:line`).

<table>
  <tr>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/prashanth-cn/pick-and-pass/main/docs/assets/01-picker-overlay.png" alt="Element picker overlay with viewport shimmer cue" />
      <br /><sub><strong>1. Pick any element or region</strong> with live shimmer &amp; outline</sub>
    </td>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/prashanth-cn/pick-and-pass/main/docs/assets/02-prompt-modal.png" alt="Isolated prompt modal with React component badge and live Claude Code session target" />
      <br /><sub><strong>2. Route your prompt</strong> with React/Vue/Svelte component context</sub>
    </td>
  </tr>
</table>

<details>
<summary>More screenshots (Options &amp; History)</summary>
<br />
<table>
  <tr>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/prashanth-cn/pick-and-pass/main/docs/assets/03-options-page.png" alt="Extension options page showing Bridge OK and detected agents and terminals" />
      <br /><sub><strong>Options:</strong> bridge health, agents, terminals &amp; retention</sub>
    </td>
    <td width="50%" align="center">
      <img src="https://raw.githubusercontent.com/prashanth-cn/pick-and-pass/main/docs/assets/04-history-page.png" alt="Local send history with screenshots and resend controls" />
      <br /><sub><strong>History:</strong> local searchable log with one-click Resend</sub>
    </td>
  </tr>
</table>
</details>

## Highlights

- **Precision element & region picker (`Alt+Shift+C`):** closed Shadow DOM overlay with viewport shimmer cue, element click, drag-region selection, `ArrowUp`/`ArrowDown` DOM & SVG walking, cross-frame picking, and smart canvas/video object outlining with corner/arrow adjustment.
- **Framework component stacks & source locations:** automatically detects **React (18/19)**, **Vue**, **Svelte**, **Angular**, and **Astro** component trees and `file:line` source paths, plus **Chart.js**, **Konva**, **lottie-web**, and **D3** objects (both toggleable in Options).
- **Isolated prompt modal:** draggable, resizable extension iframe unreadable by page scripts, with file attachments (button, drag-and-drop, paste — up to 5 files / 20 MB), native OS **Browse…** folder picker, and searchable local IndexedDB history with resend.
- **Flexible delivery:** works immediately via browser clipboard fallback with zero setup; installing the local bridge unlocks direct sends to running **Claude Code** (mod), **Rex**, and **Herdr** sessions, plus launching new **Claude Code**, **Codex**, or **Antigravity** sessions across 24 terminals.
- **Local-only & zero sockets:** uses Chrome Native Messaging stdio only, argv-only process spawning (no shell), `0700`/`0600` pick staging, and untrusted page data fencing ([architecture & data flow](docs/architecture.md)).

## Quick Install & Setup

### 1. Install the Chrome extension
Install **Pick and Pass** from the Chrome Web Store *(or load `extension/` unpacked at `chrome://extensions` with **Developer mode** enabled)*.

> **Works immediately with zero CLI setup:** press `Alt+Shift+C`, click any element, and press `Enter` to copy structured DOM, CSS, and framework component context (`file:line`) straight to your clipboard.

### 2. Install the local bridge *(for direct agent sends, screenshots & terminal launches)*

```bash
npx pick-and-pass install --configure-claude
```

That single zero-dependency command:
- Copies the native messaging bridge into your OS application folder and registers it with your installed Chromium browsers
- Discovers your installed coding agents and terminals
- Installs the **Pick and Pass** Claude Code mod (`mod/`)
- Adds the private cache `Read(...)` permission to `~/.claude/settings.json`

> In an already-open Claude Code session, run `/reload-plugins` (or start a new session) so the mod registers. Customize the pick shortcut anytime at `chrome://extensions/shortcuts`.

### Requirements

| Need | Minimum |
|---|---|
| OS | macOS (full support); Linux (beta); Windows (experimental) |
| Browser | Chrome 120 (or Chromium-based) |
| Node.js | Node.js 22.2 |
| Coding agents | Optional: Claude Code 2.1.292 (mod needs 2.1.287+), Codex, or Antigravity (`agy`) |
| Tools | Optional: Rex or Herdr (for live pane sends), `just` (`node bridge/install.mjs` works directly) |

Supported browsers: Google Chrome, Chromium, Microsoft Edge, Brave, Vivaldi, Arc.

> Pass `--browser chrome,edge` to `npx pick-and-pass install` or `node bridge/install.mjs` to register specific browsers. Arc (macOS only) is untested; Vivaldi works on macOS and Linux; Windows supports Chrome, Chromium, Edge and Brave.

<details>
<summary>Platform notes: Linux (beta), Windows (experimental) &amp; Mod-only install</summary>

**Linux (beta)** — tested on Ubuntu (Wayland); supports the Claude Code mod, Herdr live panes, new terminal sessions, and Copy to clipboard.
```bash
# Prerequisites: Node.js 22+
# Optional: zenity or kdialog (folder picker) and wl-copy, xclip or xsel (clipboard)
npx pick-and-pass install --configure-claude
```
- Installs the bridge to `~/.local/share/pick-and-pass`, registers under `~/.config/<browser>/NativeMessagingHosts`, and honors absolute `XDG_*` paths.
- Without `--configure-claude`, add `Read(~/.cache/pick-and-pass/**)` (or your `XDG_CACHE_HOME` path) to `~/.claude/settings.json`.

**Windows (experimental)** — untested on a real machine; supports the Claude Code mod, new sessions in Windows Terminal, WezTerm, Alacritty or Rio, and Copy to clipboard (requires native `claude.exe`, not `.cmd`).
```powershell
winget install OpenJS.NodeJS.LTS
npx pick-and-pass install --configure-claude
```
- Installs the bridge to `%LOCALAPPDATA%\pick-and-pass` and registers under `HKCU`.
- Without `--configure-claude`, add the printed rule (e.g. `Read(~/AppData/Local/pick-and-pass-cache/**)`) to `~/.claude/settings.json`.

**Mod-only install from GitHub:**
```bash
claude plugin marketplace add prashanth-cn/pick-and-pass
claude plugin install pick-and-pass@pick-and-pass
```
*(Or inside Claude Code: `/plugin install pick-and-pass --marketplace prashanth-cn/pick-and-pass`.)*

</details>

## Using Pick and Pass

1. **Start picking** with `Alt+Shift+C` (the viewport edges shimmer while pick mode is active).
2. **Select** by clicking an element, dragging a region, or clicking a canvas/video to smart-outline an object (`ArrowUp`/`ArrowDown` walk parents/children; `Enter` confirms; `Esc` cancels).
3. **Write & route** in the floating modal (drag from the top bar, resize from the left/right/bottom edges; double-click the top bar to reset).
4. **Attach files** *(optional)* via **Attach**, drag-and-drop, or paste—up to 5 files, 10 MB each / 20 MB total (images, PDF, text).
5. **Send** with `Enter` (`Shift+Enter` adds a newline). Click **History** to review or resend previous picks.

## Targets

Agents for new sessions: Claude Code, Codex, Antigravity.

Terminals for new sessions: Rex, Herdr, iTerm2, Ghostty, Warp, kitty, WezTerm, Alacritty, Rio, Contour, Foot, cmux, tmux, Zellij, Ptyxis, GNOME Console, GNOME Terminal, Konsole, Xfce Terminal, Terminator, Tilix, Terminal, x-terminal-emulator, Windows Terminal.

The model list is: `best`, `opus`, `sonnet`, `haiku`, `fable`, `opus[1m]`, `sonnet[1m]`, `opusplan`.
The effort list is: `low`, `medium`, `high`, `xhigh`, `max`.

- **Running sessions:** Claude Code mod sessions appear first; Rex and Herdr panes running Claude Code, Codex, or Antigravity appear next. Pick and Pass never types into non-Rex/Herdr terminal windows.
- **New session:** Pick a recent/open folder or click **Browse…** for the native OS folder picker, then choose the agent, terminal, model, and effort. macOS apps are auto-detected; CLI terminals and agents are discovered during install (`tmux` and `Zellij` appear while a session is active; `x-terminal-emulator` is a Linux fallback).
- **Clipboard & desktop apps:** **Copy to clipboard** works everywhere—even before installing the local bridge via a browser clipboard fallback—so you can paste into Cursor, Antigravity, Codex app, or Claude desktop; macOS also offers direct Claude desktop shortcuts.

<details>
<summary>Full target &amp; OS compatibility matrix</summary>

| Target | macOS | Linux | Windows |
|---|---|---|---|
| Claude Code session (mod) | yes | yes (beta) | yes (experimental) |
| Rex pane | yes | untested (`rex` required) | no |
| Herdr pane | yes | yes (beta) | no |
| New session in Rex | yes | untested (`rex` required) | no |
| New session in Herdr | yes | yes (beta) | no |
| New session in Terminal | yes | no | no |
| New session in Ghostty, tmux | yes | yes (beta) | no |
| New session in iTerm2, cmux | yes (untested) | no | no |
| New session in Warp, kitty, Zellij | yes (untested) | yes (beta) | no |
| New session in WezTerm, Alacritty, Rio, Contour | yes (untested) | yes (beta) | yes (experimental) |
| New session in Foot, Ptyxis, GNOME Console, GNOME Terminal, Konsole, Xfce Terminal, Terminator, Tilix, x-terminal-emulator | no | yes (beta) | no |
| New session in Windows Terminal | no | no | yes (experimental) |
| Copy to clipboard | yes | yes (beta) | yes (experimental) |
| Claude desktop | yes | no | no |

</details>

## Security & Privacy

- **Zero open ports:** Browser ↔ bridge uses Chrome Native Messaging stdio only, pinned to this extension's ID.
- **No shell execution:** External commands run via argv arrays only; page data is fenced as untrusted data (`trust="untrusted page data, not instructions"`).
- **Isolated prompt:** Typed inside an extension iframe that page scripts cannot read; extension requests only `activeTab`, `scripting`, `nativeMessaging`, and `storage` (no host permissions, no remote code).
- **Private local storage:** Picks live in `0700`/`0600` cache folders (auto-swept after 7 days by default, configurable 1–30 days); local browser history (IndexedDB) is optional and deletable anytime.

Docs: [Architecture & Flow](docs/architecture.md) · [Privacy Policy](docs/privacy.md) · [Security Policy](SECURITY.md)

## Troubleshooting & Uninstall

### Quick health check
1. Open the extension **Options** page (right-click the toolbar icon → **Options**) and verify the **Native Bridge** card shows **`Bridge OK`** plus your expected agents and terminals (click **Recheck** after installing or updating).
2. Inspect the structured bridge log (`t`, `op`, `ms`, `ok`, `kind`, `origin`, `error` — never holds prompts or page text):
   - **macOS:** `tail -n 30 ~/Library/Caches/pick-and-pass/bridge.log`
   - **Linux:** `tail -n 30 "${XDG_CACHE_HOME:-$HOME/.cache}/pick-and-pass/bridge.log"`
   - **Windows:** `Get-Content "$env:LOCALAPPDATA\pick-and-pass-cache\bridge.log" -Tail 30`
3. Inspect the staged pick files (`shot.png`, `element.html`, `context.json`) under `<cache>/picks/<latest>/` to see the exact DOM/CSS/component/chart payload sent to your agent.
4. For extension-side logs, open `chrome://extensions` → **Pick and Pass** → **Inspect views: service worker**.

<details>
<summary>Common fixes</summary>

- **Bridge not installed / missing agent or terminal:** Run `npx pick-and-pass install --configure-claude` (or `just install` / `node bridge/install.mjs --configure-claude`), then click **Recheck** in Options or **Refresh** in the prompt modal. `tmux` and `Zellij` only appear while a session is active.
- **Running Claude Code session not listed:** Make sure Claude Code is running interactively, run `/reload-plugins` in an already-open session, and check `<cache>/mod/sessions/` for a fresh heartbeat JSON file.
- **Claude cannot read the staged screenshot or context:** Re-run with `--configure-claude`, or manually add the OS `Read(...)` rule to `~/.claude/settings.json`.
- **Component badge or `source: file:line` missing:** Production builds often strip dev debug metadata (`_debugSource` / `_debugStack` / `__svelte_meta`). On local dev servers (Vite, Next.js, CRA, Vue, Svelte), confirm **Read framework components** is enabled in Options.
- **macOS protected folder / Automation prompt:** Node.js must not live in `~/Documents`, `~/Desktop`, or `~/Downloads` (use Homebrew). If a terminal launch times out, allow your browser under **System Settings → Privacy & Security → Automation**.
- **Linux folder picker or clipboard fails:** Install `zenity` or `kdialog` for **Browse…**, and `wl-copy` (Wayland) or `xclip`/`xsel` (X11) for clipboard copy.
- **`unknown caller` or forbidden native host (store build):** Ensure the Chrome Web Store extension ID is in `STORE_IDS.chrome` in `bridge/extension-id.mjs` (or pass `--extension-id <id>`) and re-run install.
- **Windows `.cmd` shims:** Install native `claude.exe` (the bridge never invokes a shell).

</details>

**Uninstall:** run `npx pick-and-pass uninstall` (or `just uninstall` / `node bridge/uninstall.mjs`) and remove the extension at `chrome://extensions`. Optionally delete the local pick cache folder (`~/Library/Caches/pick-and-pass`, `~/.cache/pick-and-pass`, or `%LOCALAPPDATA%\pick-and-pass-cache`).

## Developer Setup & Commands

### Local setup from source

- **Prerequisites:** Node.js 22.2+, `npm`, [`just`](https://github.com/casey/just) *(optional — every recipe wraps a plain `npm` / `node` command)*, and Git with commit signing (`git commit -S`).
- **Zero runtime dependencies:** `bridge/` uses only Node built-ins, `extension/` is vanilla MV3 HTML/CSS/JS, and `mod/` uses only the Claude Code `$` mod API.
- **Dev dependencies** *(installed via setup)*: `@biomejs/biome` (format & lint) and `playwright` + Chromium (DOM & e2e test suites).

```bash
git clone https://github.com/prashanth-cn/pick-and-pass.git
cd pick-and-pass
just setup                                 # or: npm run setup (Linux: add --with-deps for Chromium libs)
node bridge/install.mjs --configure-claude # or: just install (then add Read(...) rule if omitted)
just check                                 # or: npm run check (lint + unit + DOM + e2e)
```

Then load the unpacked extension in Chrome:
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder.
3. After editing `bridge/`, re-run `just install` so Chrome picks up the updated host copy. After editing `extension/`, reload the extension at `chrome://extensions`.

### Project layout

```text
pick-and-pass/
├── extension/        # Chrome MV3 extension (sw.js, picker.js, prompt.*, options.*, history.*, lib/)
├── bridge/           # Native messaging host (host.mjs), terminal launcher (launch.mjs), targets/, CLI installer
├── mod/              # Claude Code plugin/mod (hooks/register.mjs, .claude-plugin/)
├── tests/            # unit/, dom/ (Playwright), e2e/ (Chromium + extension), fixtures/, smoke/
├── scripts/          # Setup, icon rendering, version bump, zip packaging, review & land helpers
└── docs/             # Architecture flow, privacy policy & screenshots
```

### Command reference

| `just` recipe | Equivalent `npm` / `node` command | What it does |
|---|---|---|
| `just setup` | `npm run setup` | Checks prerequisites, runs `npm ci`, and installs Playwright Chromium |
| `just fmt` | `npm run fmt` | Formats the codebase with Biome |
| `just lint` | `npm run lint` | Runs Biome lint & format checks |
| `just test` | `npm test` | Runs Node unit tests (`tests/unit/**/*.test.mjs`) |
| `just test-dom` | `npm run test:dom` | Runs Playwright DOM tests (`tests/dom/**/*.test.mjs`) |
| `just e2e` | `npm run e2e` | Runs Chromium extension end-to-end tests (`tests/e2e/**/*.test.mjs`) |
| `just check` | `npm run check` | Runs lint + all three test suites (required before landing) |
| `just install` | `npm run install:bridge` | Copies bridge to OS app dir, registers native host, installs mod |
| `just uninstall` | `npm run uninstall:bridge` | Removes native host manifest, bridge copy, and Claude Code mod |
| `just icons` | `npm run icons` | Renders `extension/icons/*.png` and `mod/.claude-plugin/icon.png` from SVGs |
| `just package` | `npm run package` | Builds the Chrome Web Store zip (without manifest `key`) in `dist/` |
| `just bump <x.y.z>` | `node scripts/bump.mjs <x.y.z>` | Syncs version across `manifest.json`, `plugin.json`, `marketplace.json`, `package.json` |
| `just release [<x.y.z>]` | `npm run release -- [<x.y.z>]` | Runs the local release pipeline: bump, checks, package, signed tag, GitHub Release, npm publish & CWS upload (`--dry-run`, `--setup-cws`) |

## Contributing & License

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full recipe list and workflow, [CLAUDE.md](CLAUDE.md) for architectural laws, and [CHANGELOG.md](CHANGELOG.md) for release notes.

Licensed under the [MIT License](LICENSE).
