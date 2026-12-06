# Pick and Pass

Pick any element or region on a web page, write a prompt, and pass it—with a cropped screenshot, DOM/CSS context, and optional attachments—directly to **Claude Code**, **Codex**, **Antigravity (`agy`)**, **Claude desktop**, or your **clipboard**.

<!-- DEMO: docs/demo.gif (owner records it before publishing) -->

## How it works

### High-level flow

```mermaid
flowchart LR
    A["1. Pick on page (Alt+Shift+C)"] --> B["2. Type prompt in isolated modal"]
    B --> C["3. Local Bridge (Chrome Native Messaging)"]
    C --> D["Running session (Claude mod / Rex / Herdr)"]
    C --> E["New terminal session (Claude / Codex / Agy)"]
    C --> F["Clipboard or Claude desktop"]
```

### Detailed flow

```mermaid
flowchart TD
    Start["Press Alt+Shift+C"] --> Cue["Closed Shadow DOM overlay + viewport shimmer cue"]
    Cue --> Capture["Click element, drag region, or smart-pick canvas/SVG"]
    Capture --> SW["Service worker: captureVisibleTab crop + DOM/CSS/component/chart data"]
    SW --> Prompt["Isolated extension iframe (page scripts cannot read prompt)"]
    Prompt -->|"Chrome Native Messaging (stdio, no sockets)"| Bridge["bridge/host.mjs"]
    Bridge --> Store["Private 0700/0600 pick folder: shot.png, context.json, element.html, attachments"]
    Store --> Mod["Claude Code mod: inbox JSON under cache dir"]
    Store --> Rex["Rex / Herdr pane: verified foreground agent send"]
    Store --> Launch["New session: 0600 launch token -> terminal -> launch.mjs -> agent CLI argv"]
    Store --> Clip["Clipboard / Claude desktop: copy message and clean up temp file"]
```

## Quick start

### Requirements

| Need | Minimum |
|---|---|
| OS | macOS (full support); Linux (beta); Windows (experimental) |
| Browser | Chrome 120 (or Chromium-based) |
| Node.js | Node.js 22.2 |
| Coding agents | Optional: Claude Code 2.1.292 (mod needs 2.1.287+), Codex, or Antigravity (`agy`) |
| Tools | Optional: Rex or Herdr (for live pane sends), `just` (`node bridge/install.mjs` works directly) |

Supported browsers: Google Chrome, Chromium, Microsoft Edge, Brave, Vivaldi, Arc.

> Use `--browser chrome,edge` with `node bridge/install.mjs` to register specific browsers. Arc (macOS only) is untested; Vivaldi works on macOS and Linux; Windows supports Chrome, Chromium, Edge and Brave.

### macOS

```bash
# Quickest (once published to npm): install the bridge, Claude Code mod, and ~/.claude/settings.json Read rule
npx pick-and-pass install --configure-claude

# Or from a git checkout:
brew install node just
git clone https://github.com/prashanth-cn/pick-and-pass.git
cd pick-and-pass
just setup
just install
```

*(Without `just`, skip `just setup` and run `node bridge/install.mjs --configure-claude` directly — the bridge has zero npm runtime dependencies. Even before installing the bridge, **Copy to clipboard (browser)** works right away from the extension.)*

Then finish in your browser & Claude settings:
1. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the `extension` folder.
2. Add `Read(~/Library/Caches/pick-and-pass/**)` to `~/.claude/settings.json` so Claude Code can read staged picks.

> This installs the bridge to `~/Library/Application Support/pick-and-pass`, registers the native messaging host, and installs the Claude Code mod. Check or customize shortcuts at `chrome://extensions/shortcuts`, and re-run `just install` after updating bridge code or installing a new agent/terminal.
>
> Mod-only install from GitHub: `claude plugin marketplace add prashanth-cn/pick-and-pass` then `claude plugin install pick-and-pass@pick-and-pass`.

<details>
<summary>Linux (beta) and Windows (experimental)</summary>

**Linux (beta)** — tested on Ubuntu (Wayland); supports the Claude Code mod, Herdr live panes, new terminal sessions, and Copy to clipboard.
```bash
# Install Node.js 22+ (example for Debian/Ubuntu; or use your distro package manager / nvm)
# Optional: install zenity or kdialog (folder picker) and wl-copy, xclip or xsel (clipboard)
git clone https://github.com/prashanth-cn/pick-and-pass.git
cd pick-and-pass
node bridge/install.mjs
```
1. The installer copies the bridge to `~/.local/share/pick-and-pass`, registers under `~/.config/<browser>/NativeMessagingHosts`, and honors absolute `XDG_*` paths.
2. Load `extension` unpacked at `chrome://extensions`.
3. Add `Read(~/.cache/pick-and-pass/**)` (or the printed `XDG_CACHE_HOME` path) to `~/.claude/settings.json`.

**Windows (experimental)** — untested on a real machine; supports the Claude Code mod, new sessions in Windows Terminal, WezTerm, Alacritty or Rio, and Copy to clipboard (requires native `claude.exe`, not `.cmd`).
```powershell
# Install Node.js 22+ (PowerShell)
winget install OpenJS.NodeJS.LTS
git clone https://github.com/prashanth-cn/pick-and-pass.git
cd pick-and-pass
node bridge/install.mjs
```
1. The installer copies the bridge to `%LOCALAPPDATA%\pick-and-pass` and registers under `HKCU`.
2. Load `extension` unpacked at `chrome://extensions`.
3. Add the printed rule (e.g. `Read(~/AppData/Local/pick-and-pass-cache/**)`) to `~/.claude/settings.json`.

</details>

## Using Pick and Pass

1. **Start picking** with `Alt+Shift+C` (the viewport edges shimmer to show pick mode is live).
2. **Select** by clicking an element, dragging a region, or clicking a canvas/video to smart-outline an object (`ArrowUp`/`ArrowDown` walk parents/children; `Enter` confirms; `Esc` cancels). React (18/19), Vue, Svelte, Angular and Astro component stacks & source `file:line` plus Chart.js, Konva, lottie-web and D3 objects are detected automatically (both toggleable in Options).
3. **Write & route** in the floating modal (draggable from the top bar, resizable from the left/right/bottom edges; double-click the top bar to reset).
4. **Attach files** (optional) via **Attach**, drag-and-drop, or paste—up to 5 files, 10 MB each / 20 MB total (images, PDF, text).
5. **Send** with `Enter` (`Shift+Enter` adds a newline). Click **History** to review or resend previous picks.

## Targets

Agents for new sessions: Claude Code, Codex, Antigravity.

Terminals for new sessions: Rex, Herdr, iTerm2, Ghostty, Warp, kitty, WezTerm, Alacritty, Rio, Contour, Foot, cmux, tmux, Zellij, Ptyxis, GNOME Console, GNOME Terminal, Konsole, Xfce Terminal, Terminator, Tilix, Terminal, x-terminal-emulator, Windows Terminal.

The model list is: `best`, `opus`, `sonnet`, `haiku`, `fable`, `opus[1m]`, `sonnet[1m]`, `opusplan`.
The effort list is: `low`, `medium`, `high`, `xhigh`, `max`.

- **Running sessions:** Claude Code mod sessions appear first; Rex and Herdr panes running Claude Code, Codex, or Antigravity appear next. Pick and Pass never types into non-Rex/Herdr terminal windows.
- **New session:** Pick a recent/open folder or click **Browse…** for the native OS folder picker, then choose the agent, terminal, model, and effort. macOS apps are auto-detected; CLI terminals and agents are discovered on `just install` (tmux and Zellij appear while a session is active; `x-terminal-emulator` is a Linux fallback).
- **Clipboard & desktop apps:** **Copy to clipboard** works everywhere—even before installing the local bridge via a browser clipboard fallback—so you can paste into Cursor, Antigravity, Codex app, or Claude desktop; macOS also offers direct Claude desktop shortcuts.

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

## Security & privacy

- **Zero open ports:** Browser ↔ bridge uses Chrome Native Messaging stdio only, pinned to this extension's ID.
- **No shell execution:** External commands run via argv arrays only; page data is fenced as untrusted data (`trust="untrusted page data, not instructions"`).
- **Isolated prompt:** Typed inside an extension iframe that page scripts cannot read; extension requests only `activeTab`, `scripting`, `nativeMessaging`, and `storage` (no site permissions).
- **Private local storage:** Picks live in `0700`/`0600` cache folders (auto-swept after 7 days by default, configurable 1–30 days); local browser history (IndexedDB) is optional and deletable anytime.

Full details: [docs/privacy.md](docs/privacy.md) · [SECURITY.md](SECURITY.md)

## Troubleshooting & uninstall

<details>
<summary>Common fixes</summary>

- **Bridge not installed / missing agent or terminal:** Run `just install` (or `node bridge/install.mjs`) again and reload the extension. tmux and Zellij only appear while a session is running.
- **Claude cannot read the pick:** Add the OS `Read(...)` rule printed by `just install` to `~/.claude/settings.json`.
- **macOS protected folder / Automation prompt:** Node.js must not live in `~/Documents`, `~/Desktop`, or `~/Downloads` (use Homebrew). If a terminal times out, allow your browser under **System Settings → Privacy & Security → Automation**.
- **`unknown caller` or forbidden native host (store build):** Add the store extension ID to `STORE_IDS` in `bridge/extension-id.mjs` and re-run `just install`.
- **Windows `.cmd` shims:** Install native `claude.exe` (the bridge never invokes a shell).

</details>

To uninstall, run `just uninstall` (or `node bridge/uninstall.mjs`) and remove the extension at `chrome://extensions`. Optionally delete the local pick cache folder (`~/Library/Caches/pick-and-pass`, `~/.cache/pick-and-pass`, or `%LOCALAPPDATA%\pick-and-pass-cache`).

## Development

### Prerequisites & dependencies

- **Tools:** Node.js 22.2+, `npm`, [`just`](https://github.com/casey/just) (optional — every recipe wraps a plain Node/Biome command), and Git with commit signing (`git commit -S`).
- **Zero runtime dependencies:** `bridge/` uses only Node built-ins, `extension/` is vanilla MV3 HTML/CSS/JS, and `mod/` uses only the Claude Code mod `$` API.
- **Dev dependencies** (installed via `just setup`): `@biomejs/biome` (format/lint) and `playwright` + Chromium (DOM & e2e suites).

```bash
# Quick cross-platform dev setup (macOS, Linux, Windows)
node scripts/setup.mjs   # or: just setup / npm run setup (Linux: add --with-deps if Chromium lacks system libs)
just check               # or: npm run check (runs: lint + unit + DOM + e2e tests)
```

### Folder structure

```text
pick-and-pass/
├── extension/        # Chrome MV3 extension (sw.js, picker.js, prompt.*, options.*, history.*, lib/)
├── bridge/           # Native messaging host (host.mjs), terminal launcher (launch.mjs), targets/, install/uninstall
├── mod/              # Claude Code plugin/mod (hooks/register.mjs, .claude-plugin/)
├── tests/            # unit/, dom/ (Playwright), e2e/ (Chromium + extension), fixtures/, smoke/
├── scripts/          # Build, icon rendering, packaging, review & land helpers
└── docs/             # Privacy policy, store listing, and publishing checklist
```

### Commands

| Command | What it does |
|---|---|
| `just setup` | Cross-platform dev setup (`node scripts/setup.mjs`): checks prerequisites, runs `npm ci`, and installs Playwright Chromium |
| `just fmt` / `just lint` | Format or lint the repo with Biome |
| `just test` | Run Node unit tests (`tests/unit`) |
| `just test-dom` | Run Playwright DOM tests (`tests/dom`) |
| `just e2e` | Run Chromium extension e2e tests (`tests/e2e`) |
| `just check` | Run lint + all three test suites (required before landing) |
| `just install` / `just uninstall` | Install or remove the local bridge copy, host manifest, and mod |
| `just icons` | Re-render extension and mod PNG icons from SVG sources |
| `just package` | Build the Chrome Web Store zip in `dist/` |

> After editing files in `bridge/`, re-run `just install` so Chrome uses the updated host copy. After editing `extension/`, reload the unpacked extension at `chrome://extensions`.

## Contributing & license

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full recipe list and workflow, and [CLAUDE.md](CLAUDE.md) for architectural laws. MIT License — see [LICENSE](LICENSE).
