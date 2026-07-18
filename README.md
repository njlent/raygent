# raygent

Native macOS Raycast control surface for the Codex desktop app.

raygent keeps the fast, keyboard-first shape of Raycast while exposing the useful parts of a Codex task: recent threads, live state, streaming work, messages, approvals, and handoff to the full app.

## What works in v1

- Browse and search recent Codex threads.
- See live `Working`, `Needs approval`, `Needs input`, `Ready`, `Idle`, and `Error` states with distinct icons and colors.
- Open a thread inside Raycast as a newest-first chat feed that updates live without moving your selection.
- Reply from the chat search field with Return, or open the multiline composer with Command-Return.
- Keep tool activity out of the conversation while retaining an on-demand hidden activity summary.
- See Codex-style file totals with files changed, additions, and deletions in the information pane.
- Send a new message to an idle thread or steer a running turn.
- Stop the current turn.
- Approve or decline command and file-change requests.
- Answer Codex user-input questions.
- Open the same thread in the Codex desktop app with `codex://threads/{id}`.
- Fall back to the Codex app-server for history and threads not currently owned by the desktop app.

## Requirements

- macOS
- [Raycast](https://www.raycast.com/) with extension development enabled
- The current Codex desktop app at `/Applications/ChatGPT.app`, or a compatible `codex` CLI
- Node.js 22.22.2 or newer for development

Windows is intentionally excluded from the v1 manifest. Its transport and sandbox behavior can be added after the macOS experience is finished.

## Install for development

```bash
npm install
npm run dev
```

Open Raycast and run **Codex Threads**. `npm run dev` imports the extension and keeps it hot-reloaded.

If Codex is installed somewhere unusual, set **Codex Executable** in Raycast → Extensions → raygent. The default lookup order is:

1. Configured preference
2. `/Applications/ChatGPT.app/Contents/Resources/codex`
3. Common Homebrew and system CLI locations

## Architecture

raygent uses two local transports:

- **Codex app-server JSON-RPC** provides typed thread listing, persisted history, idle-thread resume, and a message/turn protocol.
- **Codex desktop IPC** attaches as a follower to threads currently owned by the desktop app. It receives snapshots and patches, then routes steering, interruption, approvals, and user input back to the owner.

The desktop IPC bridge is deliberately isolated in [`src/codex/desktop-ipc-client.ts`](src/codex/desktop-ipc-client.ts). It verifies that the local Unix socket belongs to the current user. No account tokens or credentials are read, stored, or forwarded.

The app-server API is currently marked experimental by Codex, and the desktop follower protocol is not a public compatibility contract. A Codex app update may require a small protocol-version update in `METHOD_VERSIONS`.

## Development

```bash
npm test
npm run lint
npm run build
```

`npm run build` creates the production bundle under `dist/`.

## Current limits

- Local macOS threads only; remote hosts and Windows are later work.
- Text prompts and question answers only; composing new image/file attachments is not in v1.
- A Raycast Store profile handle must be set in `author` before publication. The current manifest keeps the repository owner's intended handle.
