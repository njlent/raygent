<div align="center">

 <h1> <img src="assets/icon_prism-big.png" width="100px">
 <br/>
 Raygent</h1>

 <img src="https://img.shields.io/badge/Raycast Extension-fff?logo=raycast"/> 
 <br>
 <img src="https://custom-icon-badges.demolab.com/badge/Codex-1a66ac?logo=openai"/> 
 <img src="https://img.shields.io/badge/Claude_Code-D97757?logo=claude&logoColor=fff"/> 
 <img src="https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=F0F0F0"/>
 <img src="https://img.shields.io/badge/Windows-0078D4?logo=windows&logoColor=fff"/>

</div>
<br/>

Native Raycast control surface for Codex App, Codex CLI, and Claude Code CLI on macOS and Windows.

raygent keeps the fast, keyboard-first shape of Raycast while exposing current and past coding-agent threads, live state, messages, file totals, replies, and native handoff.

> [!IMPORTANT]
> This extension is still in development and neither feature complete nor stable.

## What works in v1

- Use **raygent** for one unified list, or open dedicated **Codex App Threads**, **Codex CLI Threads**, and **Claude Code Threads** commands.
- Start a distinct Codex App, Codex CLI, or Claude Code task with a project, task name, local file context, and live harness-specific model, effort, and permission choices.
- Browse and search current, past, and archived Codex threads plus local Claude Code history.
- Group the unified list by project by default; disable project grouping in extension preferences for one timeline.
- Sort every thread list strictly by last-updated date, newest first.
- Identify every unified-list source using the far-right Codex or Claude icon; Codex always uses the Codex mark.
- See live `Working`, `Needs approval`, `Needs input`, `Ready`, `Idle`, and `Error` states with distinct icons and colors that remain stable when selection moves to another row.
- Open a thread inside Raycast as a newest-first chat feed that updates live without moving your selection.
- Reply from the chat search field with Return, or open the multiline composer from the Action Panel.
- Keep tool activity out of the conversation while retaining a lazy, memory-bounded hidden activity summary.
- See Codex-style file totals with files changed, additions, and deletions in the information pane.
- Send a new message to an idle thread or steer a running turn.
- Stop the current turn.
- Open any thread with Return, then review commands, reasons, permission details, and normal thread metadata in its visible approval row before approving; `Command-Shift-A` on macOS and `Control-Shift-A` on Windows remain available as optional shortcuts.
- Answer Codex user-input questions.
- Monitor every working or attention-blocked task from the fast-refreshing, project-grouped menu-bar Attention Center with written state/source labels and state icons, optionally retain the last 3–10 active tasks, and open any item directly inside raygent.
- Inspect command output, tool inputs, reasoning summaries, changed files, and Codex diffs.
- Stream Claude Code responses while a Raycast-started turn is running.
- Export a transcript, copy a focused handoff prompt, or start the handoff in the other agent.
- See repository branch, working-tree state, latest commit, and remote actions inside each thread.
- Run **raygent Diagnostics** to verify executables, history, app-server, and desktop IPC health.
- Open the same thread in the Codex desktop app with `codex://threads/{id}`.
- Fall back to the Codex app-server for history and threads not currently owned by the desktop app.
- Resume Codex CLI and Claude Code sessions in Terminal on macOS or Windows Terminal/PowerShell on Windows.
- Send prompts to idle Claude Code sessions from Raycast using its persisted session ID.

## Requirements

- macOS or Windows
- [Raycast](https://www.raycast.com/) with extension development enabled
- The current Codex desktop app, or a compatible `codex` CLI
- Claude Code for Claude session replies and Terminal resume; history browsing works from `~/.claude/projects`
- Node.js 22.22.2 or newer for development

The Attention Center menu-bar extra is available on macOS. Raycast does not currently expose menu-bar commands on Windows; the main **raygent** command still groups tasks needing attention at the top of the list.

## Install for development

```bash
npm install
npm run dev
```

Open Raycast and run **raygent**. `npm run dev` imports the commands and keeps them hot-reloaded.

If Codex is installed somewhere unusual, set **Codex Executable** in Raycast → Extensions → raygent. The default lookup order is:

1. Configured preference
2. On macOS, the Codex desktop runtime, followed by common CLI locations and `PATH`
3. On Windows, the standalone/npm CLI, followed by the Codex desktop runtime and `PATH`; both use the same Codex history

Claude Code lookup order:

1. Configured **Claude Code Executable** preference
2. `~/.local/bin/claude` (`claude.exe` on Windows)
3. The npm global bin directory and `PATH`, plus common Homebrew locations on macOS

Claude history and Terminal resume honor `CLAUDE_CONFIG_DIR` when set.

## Architecture

raygent uses three local transports:

- **Codex app-server JSON-RPC** provides typed thread listing, persisted history, idle-thread resume, and a message/turn protocol.
- **Codex desktop IPC** attaches as a follower to threads currently owned by the desktop app. It receives snapshots and patches, then routes steering, interruption, approvals, and user input back to the owner through a user-owned Unix socket on macOS or a local named pipe on Windows.
- **Claude Code JSONL history** provides local session discovery, titles, chat messages, models, hidden tool activity, and Edit/Write file totals. An incremental cache and recursive file watcher avoid rescanning unchanged histories. Idle sessions resume through the installed Claude Code CLI.

The desktop IPC bridge is deliberately isolated in [`src/codex/desktop-ipc-client.ts`](src/codex/desktop-ipc-client.ts). It verifies Unix-socket ownership on macOS and connects to Codex's OS-protected local named pipe on Windows. No account tokens or credentials are read, stored, or forwarded.

The app-server API is currently marked experimental by Codex, and the desktop follower protocol is not a public compatibility contract. A Codex app update may require a small protocol-version update in `METHOD_VERSIONS`.

## Development

```bash
npm test
npm run lint
npm run build
```

`npm run build` creates the production bundle under `dist/`.

## Current limits

- Local threads only; remote hosts are not supported.
- The menu-bar Attention Center is macOS-only because Raycast menu-bar commands are unavailable on Windows; attention grouping remains available in the main list.
- Codex receives local images and file mentions natively. Claude Code receives selected local paths as explicit task context.
- Claude Code sessions active in another terminal are read-only in Raycast to avoid concurrent writers; resume them in Terminal to interact.
- New Claude tasks default to `acceptEdits`; the new-task form can select any permission mode exposed by the installed CLI. Resume in Terminal for interactive approval flows.
- Claude file totals come from recorded `Edit` and `Write` tool calls. Exact line totals appear for `Edit`; `Write` and shell-driven changes cannot provide reliable line deltas.
- A Raycast Store profile handle must be set in `author` before publication. The current manifest keeps the repository owner's intended handle.
