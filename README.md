# Pick to Claude

Pick an element on any web page, type what you want, and send it with a screenshot and page context to Claude Code.

<!-- DEMO: docs/demo.gif (owner records it before publishing) -->

## What it does

- **Pick.** Press a shortcut, then click an element or drag a region on the page.
- **Prompt.** Type what you want in a small frame the page cannot read.
- **Targets.** Send the prompt, a screenshot and the element context to a Claude Code session, a Rex pane, or a new Rex session.
- **Files stay local.** Each pick is saved in a private folder on your Mac and deleted after 7 days.
- **Claude Code mod.** A small mod delivers the pick to a running Claude Code session as a message.

## Requirements

| Need | Minimum |
|---|---|
| Claude Code | Claude Code 2.1.292 (mods need 2.1.287+; install uses `claude plugin install --marketplace`) |
| Node.js | Node.js 22.2 |
| Chrome or Chromium browser | Chrome 120 |
| OS | macOS only; Linux and Windows not supported yet |
| Rex | optional, for Rex targets |
| just | optional (`node bridge/install.mjs` works) |

## Install

macOS. You need a clone of this repository.

1. Run `just setup` to install the packages.
2. Run `just install`. It copies the bridge to `~/Library/Application Support/pick-to-claude`, registers the native messaging host and installs the Claude Code mod. Without `just`, run `node bridge/install.mjs`.
3. Open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick the `extension` folder.
4. Check the shortcut at `chrome://extensions/shortcuts`.
5. Add the rule `Read(~/Library/Caches/pick-to-claude/**)` to `~/.claude/settings.json`, so Claude can read the picks.

To get only the Claude Code mod from the GitHub marketplace, run `claude plugin marketplace add prashanth-cn/pick-to-claude`, then `claude plugin install pick-to-claude@pick-to-claude`.

After you change bridge code, run `just install` again.

The installer registers the bridge with Google Chrome, and with Chromium, Microsoft Edge, Brave, Vivaldi and Arc when their profile folder exists. To choose the browsers yourself, run `node bridge/install.mjs --browser chrome,edge`.

### Linux

Not supported yet.

### Windows

Experimental. Only the Claude Code mod target works; Rex and Claude desktop are not available. You need the native `claude.exe`, not a `.cmd` script.

1. In PowerShell, run `node bridge/install.mjs`. It copies the bridge to `%LOCALAPPDATA%\pick-to-claude` and registers the host under `HKCU` for Chrome, Chromium, Edge and Brave.
2. Open `chrome://extensions`, turn on Developer mode, choose "Load unpacked" and pick the `extension` folder.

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
- **Rex pane.** Sends to a Rex pane where Claude is the foreground program.
- **New session.** Starts a new Claude session in Rex with your prompt.

## Privacy and security

- No open network port.
- The browser talks only to a helper you installed, and only this extension may start it.
- The helper runs programs without a shell.
- Page content is marked as untrusted data for Claude.
- Your prompt is typed in a frame the page cannot read.
- The extension asks for four permissions and no site access.
- Logs hold no prompt text or page content.
- Files stay in one private folder and are deleted after 7 days.
- History stays in this browser profile (IndexedDB): prompts, targets, thumbnails and the picked page data, for 30 days by default. Turn it off or clear it in the options and the history page.

To report a problem, see [SECURITY.md](SECURITY.md).

## Uninstall

1. Run `just uninstall`. Without `just`, run `node bridge/uninstall.mjs`.
2. Remove the extension at `chrome://extensions`.
3. Picks stay in `~/Library/Caches/pick-to-claude`. Delete that folder to remove them.

## Troubleshooting

- **The bridge is not installed.** Run `just install` (or `node bridge/install.mjs`), then reload the extension.
- **macOS protects the host folder.** Chrome cannot start programs in `~/Documents`, `~/Desktop` or `~/Downloads`. The installer copies the bridge to `~/Library/Application Support/pick-to-claude` for this reason. If the install output warns that Node.js is in a protected folder, install Node.js somewhere else, such as Homebrew, and run `just install` again.
- **Claude cannot read the pick.** Add the rule `Read(~/Library/Caches/pick-to-claude/**)` to `~/.claude/settings.json`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
