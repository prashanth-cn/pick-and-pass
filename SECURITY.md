# Security

## Report a problem

Report a vulnerability privately through GitHub: <https://github.com/prashanth-cn/pick-to-claude/security/advisories/new>

Do not open a public issue for a vulnerability.

## Scope

The extension (`extension/`), the bridge (`bridge/`) and the Claude Code mod (`mod/`).

## Threat model

- Pages are untrusted. Page data goes to Claude only inside a block marked as untrusted data.
- No sockets. The bridge has no listening port; it speaks only Chrome native messaging over stdio.
- Chrome starts the host only for this extension's ID, and the host checks it again.
- Programs run with argument arrays. There is no shell.
- Files are in one folder: folders 0700, files the bridge writes 0600.
- Logs carry no content: no prompt text, page text, HTML or URL path.

## Known limits

<!-- Empty for now; the security review fills this list. -->
