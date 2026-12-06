# Privacy policy

Pick and Pass is a Chrome extension with a small helper program (the bridge) on your computer. It has no server and no account. This page says what it stores, where, and what leaves your computer.

## What leaves your computer

- The extension does not send anything to the author or to any server of its own. It has no analytics, no tracking and no remote code.
- The one network request the extension makes is the fetch of a picked image (an `<img>` or a CSS background) from the address the page gives for it. The browser makes this request to the address the page gives, which can be another host. The request carries cookies only when that address is on the page's own origin. A cross-origin image that the server does not allow is blocked.
- When you press Send, the extension passes your prompt, a screenshot of the tab and the picked page data (the element's HTML, text, styles, address and image) to the bridge on your computer. The bridge hands this to the target you chose: a Claude Code session (mod), a Rex or Herdr pane (Claude Code, Codex or Antigravity), a new session in Rex, Herdr or a terminal, Claude desktop, or the OS clipboard. That program then handles the data under its own terms, for example when your agent sends it to its model provider. Pick and Pass does not control this step. Only send what you are willing to share with that program.

## What is stored, and where

1. Browser storage (`chrome.storage.local`, in your browser profile): your settings (submit option, chart-library option, framework-component option, history on or off, history days, pick retention days, the default/last agent, terminal, model and effort), the time of your 20 most recent targets, and the position of the prompt frame. `chrome.storage.session` keeps the pick in progress until the browser closes.
2. History (IndexedDB in the extension's own storage, in your browser profile; page scripts cannot read it): each send with its prompt, target, the site's origin, attachment names and sizes, the time, status and any status note, and each picked page's full address, frame, component and chart metadata, screenshot thumbnail, screenshot, HTML, text, styles and image (an image over 2 MB is not kept). It is kept for 30 days by default (you can set 1 to 365), at most 500 sends and 200 MB. You can turn history off on the options page and delete entries on the history page.
3. Bridge files, in one private folder on your computer (`~/Library/Caches/pick-and-pass` on macOS; the XDG cache folder on Linux; a folder under your local app data on Windows):
   - `picks/`: one folder per pick with the screenshot, the page data, the original image and any files you attached (at most 5 files, 20 MB in total). Folders are deleted after 7 days by default (you can set 1 to 30), and when you cancel.
   - `mod/`: the Claude Code mod's session files and the message inbox. A message and its confirmation are deleted when the send ends; ended or day-old session files are removed on the bridge's next sweep; inbox files after an hour.
   - `bridge.log`: time, operation, duration, success, target kind, the site's origin and an error text. It never holds your prompt, page text or HTML, or a page address beyond its origin.
   Folders are private to your user account (mode 0700); files the bridge writes are 0600 (on Windows those modes are not applied; the folder sits under your own user profile).

## Control and removal

Turn history off or clear it in the extension. Run `just uninstall` (or `node bridge/uninstall.mjs`) to remove the helper, and delete the folder above to remove stored picks. Removing the extension deletes its browser storage and history.

## Chrome Web Store Limited Use disclosure

Pick and Pass's use of information captured from web pages adheres to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/), including the Limited Use requirements. Data is captured only when you explicitly invoke the picker, stays on your computer, and is never sold, used for advertising, or transferred to any server by the extension.

## Contact

Questions and reports: open an issue or a private security advisory at https://github.com/prashanth-cn/pick-and-pass.
