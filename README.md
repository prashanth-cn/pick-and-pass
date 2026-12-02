# Pick and Pass

Pick an element on any web page, type what you want, and pass it with a screenshot and page context to Claude Code, Codex, Antigravity (agy), or your clipboard.

<!-- DEMO: docs/demo.gif (owner records it before publishing) -->

## What it does

- **Pick.** Press a shortcut, then click an element or drag a region on the page.
- **Prompt.** Type what you want in a small frame the page cannot read.
- **Targets.** Send the prompt, a screenshot and the element context to a running Claude Code session, a Rex pane (Claude Code, Codex or Antigravity), a new session in Rex or a terminal, Claude desktop, or your clipboard. See [Targets](#targets) for what each OS supports.
- **Files stay local.** Each pick is saved in a private folder on your computer. The bridge deletes it after 7 days by default.
- **Claude Code mod.** A small mod delivers the pick to a running Claude Code session as a message.

## Requirements

| Need | Minimum |
|---|---|
| Claude Code | optional; Claude Code 2.1.292 (mods need 2.1.287+; install uses `claude plugin install --marketplace`) |
| Codex / Antigravity (`agy`) | optional, for Codex or Antigravity targets |
| Node.js | Node.js 22.2 |
| Chrome or Chromium browser | Chrome 120 |
| OS | macOS (full support); Linux (beta); Windows (experimental) |
| Rex | optional, for Rex targets |
| just | optional (`node bridge/install.mjs` works) |

## Install

Every install needs a clone of this repository. The extension is loaded unpacked from the `extension` folder.

The installer registers the bridge with the browsers it finds.

Supported browsers: Google Chrome, Chromium, Microsoft Edge, Brave, Vivaldi, Arc.
Arc is untested: its profile folder is unverified, and it works on macOS only. Vivaldi works on macOS and Linux. Windows supports Chrome, Chromium, Edge and Brave.
To choose the browsers yourself, run `node bridge/install.mjs --browser chrome,edge`.

### macOS

macOS has full support.

1. Run `just setup` to install the packages.
2. Run `just install`. It copies the bridge to `~/Library/Application Support/pick-and-pass`, registers the native messaging host and installs the Claude Code mod. Without `just`, run `node bridge/install.mjs`.
3. Open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick the `extension` folder.
4. Check the shortcut at `chrome://extensions/shortcuts`.
5. Add the rule `Read(~/Library/Caches/pick-and-pass/**)` to `~/.claude/settings.json`, so Claude can read the picks.

To get only the Claude Code mod from the GitHub marketplace, run `claude plugin marketplace add prashanth-cn/pick-and-pass`, then `claude plugin install pick-and-pass@pick-and-pass`.

After you change bridge code, run `just install` again.

### Linux

Linux is in beta. The owner has not run it on a real machine. The Claude Code mod, new sessions in a terminal, and Copy to clipboard are the supported targets.

1. Run `node bridge/install.mjs`. It copies the bridge to `~/.local/share/pick-and-pass` and registers the host in `~/.config/<browser>/NativeMessagingHosts`, where `<browser>` is `google-chrome`, `chromium`, `microsoft-edge`, `BraveSoftware/Brave-Browser` or `vivaldi`. The bridge follows `XDG_DATA_HOME`, `XDG_CACHE_HOME` and `XDG_CONFIG_HOME` when they are absolute paths.
2. Open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick the `extension` folder.
3. Add the rule `Read(~/.cache/pick-and-pass/**)` to `~/.claude/settings.json`. Use the path that the install output prints if you set `XDG_CACHE_HOME`.

### Windows

Windows is experimental. The owner has not run it on a real machine. The Claude Code mod, new sessions in Windows Terminal or WezTerm, and Copy to clipboard work; Rex and Claude desktop are not available. You need the native `claude.exe`, not a `.cmd` script.

1. In PowerShell, run `node bridge/install.mjs`. It copies the bridge to `%LOCALAPPDATA%\pick-and-pass` and registers the host under `HKCU` for Chrome, Chromium, Edge and Brave.
2. Open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick the `extension` folder.
3. Add the rule that the install output prints to `~/.claude/settings.json`. It looks like `Read(~/AppData/Local/pick-and-pass-cache/**)`.

## Use

1. Press the shortcut (default `Alt+Shift+C`).
2. Move the mouse over the page and click an element. Or drag to pick a region.
3. Press `ArrowUp` or `ArrowDown` to move to the parent or child of the element.
4. Press `Enter` to pick the highlighted element. Press `Esc` to cancel.
   On a canvas or video, a click outlines the object under the pointer instead: press `Enter` to pick it, or `Esc` to go back. `Enter` while hovering still picks the whole canvas.
   Canvas coordinates do not account for CSS transforms or `object-fit` on the canvas.
   When the page uses Chart.js, Konva, lottie-web or D3, the pick also names the object under it (an `object:` line). The extension passes only two coordinates to a small function that runs in the page; the answer is cut, checked and treated as untrusted page data. Turn it off with `Name chart objects` in the options.
5. Type your prompt and send it. To add files, press `Attach`, drop them on the dialog, or paste an image: up to 5 files, 10 MB each and 20 MB in total (images, PDF and text files). They go to every target.

## Targets

- **Claude Code session.** Needs the Claude Code mod. The pick arrives as a message in a session that is running.
- **Rex pane.** Sends to a Rex pane where Claude Code, Codex or Antigravity is the foreground program.
- **New session.** Starts a new coding agent session (Claude Code, Codex or Antigravity) with your prompt in the folder you choose — pick from recent/open project folders or click **Browse…** for the native OS folder picker, then choose the agent, terminal ("Start in"), model and effort. The options page sets the default agent and terminal, and the prompt remembers the last ones you used.
- **Copy to clipboard.** Copies the message to your OS clipboard so you can paste it into any desktop app (Codex app, Antigravity, Cursor, ChatGPT or Claude desktop).
- **Claude desktop.** Copies the message to the clipboard and brings Claude desktop to the front (paste it with `Cmd+V`), or opens a new Claude desktop session with the prompt filled in.

pick-and-pass never types into a terminal window. To reach a Claude session that already runs outside Rex, use the Claude Code mod.

Agents for new sessions: Claude Code, Codex, Antigravity.

Terminals for new sessions: Rex, iTerm2, Ghostty, kitty, WezTerm, tmux, GNOME Terminal, Konsole, Terminal, x-terminal-emulator, Windows Terminal.

The bridge lists the ones it finds. macOS apps are found in /Applications, /System/Applications/Utilities and ~/Applications; a command-line terminal is found by `just install`, so run it again after you install one. tmux is listed while a tmux server runs, and the session opens in a new tmux window. x-terminal-emulator is listed only when no other Linux terminal is found.

The model list is: `best`, `opus`, `sonnet`, `haiku`, `fable`, `opus[1m]`, `sonnet[1m]`, `opusplan`.
The effort list is: `low`, `medium`, `high`, `xhigh`, `max`.

| Target | macOS | Linux | Windows |
|---|---|---|---|
| Claude Code session (mod) | yes | yes (beta) | yes (experimental) |
| Rex pane | yes | untested; the bridge tries it, and if `rex` is missing you get `rex not found` | no |
| New session in Rex | yes | untested; the bridge tries it, and if `rex` is missing you get `rex not found` | no |
| New session in Terminal, iTerm2 | yes (untested) | no | no |
| New session in Ghostty, kitty | yes (untested) | yes (beta) | no |
| New session in WezTerm | yes (untested) | yes (beta) | yes (experimental) |
| New session in tmux | yes (untested) | yes (beta) | no |
| New session in GNOME Terminal, Konsole, x-terminal-emulator | no | yes (beta) | no |
| New session in Windows Terminal | no | no | yes (experimental) |
| Copy to clipboard | yes | yes (beta) | yes (experimental) |
| Claude desktop | yes | no | no |

## Privacy and security

- No open network port.
- The browser talks only to a helper you installed, and only this extension may start it.
- The helper runs programs without a shell.
- Page content is marked as untrusted data for the agent.
- Your prompt is typed in a frame the page cannot read.
- The extension asks for four permissions and no site access.
- Logs hold no prompt text or page content.
- When you press Send, your prompt, the screenshot and the picked page data go to the target you chose. That program then handles them under its own terms.
- Files stay in one private folder (folders 0700, files 0600; not applied on Windows). The bridge deletes a pick after 7 days by default. You can set 1 to 30 days in the options.
- A pick holds at most 5 attached files and 20 MB of attachments in total.
- History stays in this browser profile (IndexedDB): prompts, targets, the page address, thumbnails, screenshots and the picked page data. It keeps 30 days by default (1 to 365), at most 500 sends and 200 MB. Turn it off in the options (new sends are then not kept; kept ones still expire after the set days), or delete entries on the history page.

The full policy is in [docs/privacy.md](docs/privacy.md).

To report a problem, see [SECURITY.md](SECURITY.md).

## Uninstall

On every OS, remove the extension at `chrome://extensions` at the end.

- **macOS.** Run `just uninstall`, or `node bridge/uninstall.mjs`. Picks stay in `~/Library/Caches/pick-and-pass`. Delete that folder to remove them.
- **Linux.** Run `node bridge/uninstall.mjs`. Picks stay in `~/.cache/pick-and-pass`. Delete that folder to remove them.
- **Windows.** In PowerShell, run `node bridge/uninstall.mjs`. It removes the `HKCU` keys and the folder `%LOCALAPPDATA%\pick-and-pass`. Picks stay in `%LOCALAPPDATA%\pick-and-pass-cache`. Delete that folder to remove them.

## Troubleshooting

- **Bridge not installed.** Run `just install` (or `node bridge/install.mjs`), then reload the extension.
- **`unknown caller` or "Access to the specified native messaging host is forbidden." after a store install.** When a store ID is missing from `allowed_origins`, Chrome refuses to start the host and the extension shows Chrome's own text, "Access to the specified native messaging host is forbidden." When the host starts but the ID is not accepted, the bridge says `unknown caller`. The bridge accepts only the pinned extension ID and the IDs in `STORE_IDS` in `bridge/extension-id.mjs`. Add the store ID there, then run `just install` (or `node bridge/install.mjs`) again.
- **`.cmd` claude on Windows.** The bridge never uses a shell, so it cannot run a `.cmd` or `.bat` script. Install the native `claude.exe`, then run `node bridge/install.mjs` again.
- **Claude cannot read the pick.** Add the Read rule for your OS to `~/.claude/settings.json`: `Read(~/Library/Caches/pick-and-pass/**)` on macOS, `Read(~/.cache/pick-and-pass/**)` on Linux, the rule the installer prints on Windows.
- **`rex not found`.** Install Rex so that it is on your PATH, then run `just install` (or `node bridge/install.mjs`) again.
- **macOS protects the host folder.** Chrome cannot start programs in `~/Documents`, `~/Desktop` or `~/Downloads`. The installer copies the bridge to `~/Library/Application Support/pick-and-pass` for this reason. If the install output warns that Node.js is in a protected folder, install Node.js somewhere else, such as Homebrew, and run `just install` again.
- **An agent is missing from the Agent list.** Install `claude`, `codex` or `agy` so it is on your PATH, then run `just install` (or `node bridge/install.mjs`) again.
- **A terminal is missing from Start in.** Run `just install` (or `node bridge/install.mjs`) again after you install it. tmux shows only while a tmux server runs.
- **"… did not start Claude within 20 s".** The terminal opened but did not run the launcher. On macOS, allow your browser in System Settings > Privacy & Security > Automation, then send again.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
