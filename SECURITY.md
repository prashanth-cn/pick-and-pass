# Security

## Report a problem

Report a vulnerability privately through GitHub: <https://github.com/prashanth-cn/pick-to-claude/security/advisories/new>

Do not open a public issue for a vulnerability.

## Scope

The extension (`extension/`), the bridge (`bridge/`) and the Claude Code mod (`mod/`).

## Threat model

- Pages are untrusted. Page data goes to Claude only inside a block marked as untrusted data.
- No sockets. The bridge has no listening port; it speaks only Chrome native messaging over stdio.
- Chrome starts the host only for this extension's IDs (the pinned ID and the store IDs), and the host checks the ID again.
- Programs run with argument arrays. There is no shell.
- Files are in one folder: folders 0700, files the bridge writes 0600 (on Windows the modes are not applied; the folder sits in the user's own profile, which other users cannot read by default).
- Logs carry no content: no prompt text, page text, HTML or URL path.

## Known limits

- Scene values that are not quoted (a Chart.js value, a Konva node, a D3 datum) are page data on one line inside the block. A page can make them read like extra fields (for example `, label "x"`); they are cut to 200 characters and never leave the block.
- A saved original.svg is cleaned by a text filter (script, foreignObject, iframe, embed, object, handler and style elements, event handlers and script URLs are removed; if anything of that kind survives or the filter would need too much work, the whole file is made inert as escaped text) and marked as untrusted. It is still page data: open it in a browser only if you trust the page.
- A send to a Claude Code mod session that is still waiting after 2.5 s is reported as queued. If Claude Code drops it later, the extension is not told.
