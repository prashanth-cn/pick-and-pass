# Security

## Report a problem

Report a vulnerability privately through GitHub: <https://github.com/prashanth-cn/pick-and-pass/security/advisories/new>

Do not open a public issue for a vulnerability.

## Scope

The extension (`extension/`), the bridge (`bridge/`) and the Claude Code mod (`mod/`).

## Threat model

- Pages are untrusted. Page data goes to the agent only inside a block marked as untrusted data.
- No sockets. The bridge has no listening port; it speaks only Chrome native messaging over stdio.
- Chrome starts the host only for this extension's IDs (the pinned ID and the store IDs), and the host checks the ID again.
- Programs run with argument arrays. There is no shell.
- Files are in one folder: folders 0700, files the bridge writes 0600 (on Windows the modes are not applied; the folder sits in the user's own profile, which other users cannot read by default).
- Logs carry no content: no prompt text, page text, HTML or URL path.

## Known limits

- Scene values that are not quoted (a Chart.js value, a Konva node, a D3 datum) are page data on one line inside the block. A page can make them read like extra fields (for example `, label "x"`); they are cut to 200 characters and never leave the block.
- A saved original.svg is cleaned by a text filter (script, foreignObject, iframe, embed, object, handler, style, meta, link and base elements, event handlers and script URLs are removed; DOCTYPE/ENTITY declarations, extra XML processing instructions, XSLT/XHTML namespaces, anything live that survives, or inputs needing too much work make the whole file inert as escaped text) and marked as untrusted. It is still page data: open it in a browser only if you trust the page.
- A send to the clipboard or Claude desktop copies the message to the system clipboard and leaves it there for you to paste.
- A send to a Claude Code mod session that is still waiting after 2.5 s is reported as queued. If Claude Code drops it later, the extension is not told.
- A page controls its own DOM: it can hide, cover or restyle the picker overlay and the prompt box, for example to steer a click onto Send. It cannot read the prompt or send clicks or keys into it (the prompt is an extension frame), so Send only sends what you typed.
- A page can tell that the extension is installed by loading chrome-extension://<id>/prompt.html, which must be web-accessible to show on the page. Chrome's use_dynamic_url would hide it but is not used: it changes the address the service worker checks the prompt by, and its support from Chrome 120 on is unproven.
- A new session gets the prompt as an argument of the agent CLI (`claude`, `codex` or `agy`), as Rex sessions always did: other programs of the same user can read it in the process list while that process runs.
- A new session outside Rex keeps the prompt in a 0600 file in the pick folder until the terminal runs the launcher, at most 20 s.
