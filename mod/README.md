# Pick and Pass (Claude Code Mod)

Pick and Pass is a Claude Code mod that pairs with the [Pick and Pass Chrome extension and local bridge](https://github.com/prashanth-cn/pick-and-pass). It lets you click any element or drag a region on a web page in Chrome, write a prompt in an isolated extension overlay, and deliver the prompt together with a cropped screenshot, DOM/CSS context, and optional attachments straight into your active interactive Claude Code session.

## How it works

The mod uses only the Claude Code mod API (`$.fs`, `$.clock`, `$.env`, `$.session`, `$.prompt`) and communicates with the local Pick and Pass bridge exclusively through private local files under your OS cache directory:

- **macOS:** `~/Library/Caches/pick-and-pass/mod/`
- **Linux:** `${XDG_CACHE_HOME:-~/.cache}/pick-and-pass/mod/`
- **Windows:** `%LOCALAPPDATA%\pick-and-pass-cache\mod\`

When an interactive Claude Code session starts, `hooks/register.mjs` writes a session heartbeat (`sessions/<session-id>.json`) and polls its per-session inbox (`inbox/<session-id>/`) for incoming messages from the local bridge. Every incoming message is validated (schema, size limit, expiration, and no control or bidi override characters) before the mod either submits it as a user turn or fills your prompt input box, then writes an acknowledgment file.

The mod opens no network sockets, makes no external HTTP requests, and never runs shell commands.

## Setup

1. Install this plugin in Claude Code (from the Anthropic plugin directory, or in one step from the GitHub marketplace on Claude Code 2.1.275+):

```text
/plugin install pick-and-pass --marketplace prashanth-cn/pick-and-pass
```

2. Install the [Pick and Pass](https://github.com/prashanth-cn/pick-and-pass) Chrome extension and run the one-command local bridge installer (Node.js 22+):

```bash
npx pick-and-pass install --configure-claude
```

This installs the local bridge, registers Chrome's native messaging host, and automatically adds the cache `Read(...)` permission rule to `~/.claude/settings.json` so Claude Code can read staged pick screenshots and context files. (If you prefer to add the rule manually instead of passing `--configure-claude`, add `Read(~/Library/Caches/pick-and-pass/**)` on macOS, `Read(~/.cache/pick-and-pass/**)` on Linux, or `Read(~/AppData/Local/pick-and-pass-cache/**)` on Windows.)

## Example use cases

1. **Fix a broken layout or CSS alignment**
   - Press `Alt+Shift+C` on your local dev server, click the misaligned card or navigation bar, select your running Claude Code session, and send:
   - *"This pricing card overflows on narrow viewports. Inspect the attached screenshot and computed styles, find the component in this repo, and fix the flex wrapping."*

2. **Debug a data visualization or SVG component**
   - Press `Alt+Shift+C` on a dashboard chart (Chart.js, D3, Konva, or SVG), click the canvas or drag a region around the clipped axis label, and send:
   - *"The Y-axis labels are getting cut off on the left edge. Compare the picked element dimensions and chart metadata against our chart config and adjust the padding."*

3. **Match a design mockup or audit form accessibility**
   - Press `Alt+Shift+C`, select the checkout form modal, attach a reference PNG mockup via drag-and-drop in the Pick and Pass prompt box, and send:
   - *"Update this modal's spacing, button contrast, and focus states to match the attached reference mockup while keeping all form inputs keyboard-accessible."*

## Troubleshooting & debugging

- **Session does not appear in the extension target list:** Confirm Claude Code is running interactively (non-interactive runs do not register a heartbeat), run `/reload-plugins` in an already-open session, and check that `npx pick-and-pass install --configure-claude` succeeded and the extension **Options** page reports `Bridge OK`.
- **Inspect bridge & mod state:** Check `<cache>/bridge.log` for sanitized operation logs (`op`, `ok`, `error`), `<cache>/mod/sessions/` for active session heartbeat files, and `<cache>/picks/<latest>/context.json` for staged pick metadata.
- **Claude cannot read the staged screenshot or context:** Re-run `npx pick-and-pass install --configure-claude` or confirm the `Read(...)` cache path rule for your OS is present in `~/.claude/settings.json`.
- **Fill-only send refused because a dialog is open:** Close the active modal/dialog in Claude Code (or enable auto-submit in the extension) and send again.
- **Need help or found a bug:** Open an issue at https://github.com/prashanth-cn/pick-and-pass/issues.

## Privacy & license

All pick data stays local between your browser, the local bridge, and the Claude Code session you choose. See the [Privacy Policy](https://github.com/prashanth-cn/pick-and-pass/blob/main/docs/privacy.md) and [SECURITY.md](https://github.com/prashanth-cn/pick-and-pass/blob/main/SECURITY.md). Released under the [MIT License](LICENSE).
