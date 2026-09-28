<div align="center">

 <h1> <img src="assets/icon_prism-big.png" width="100px">
 <br/>
 Raygent</h1>

 <img src="https://img.shields.io/badge/Raycast Extension-fff?logo=raycast"/> 
 <br>
 <img src="https://custom-icon-badges.demolab.com/badge/Codex-1a66ac?logo=openai"/> 
 <img src="https://img.shields.io/badge/Claude_Code-D97757?logo=claude&logoColor=fff"/> 
 <img src="https://img.shields.io/badge/OpenCode-111?logo=opencode&logoColor=fff"/>
 <!--<img src="https://img.shields.io/badge/pi agent-000?logo=pi&logoColor=fff)"/> -->
 <br>
 <img src="https://img.shields.io/badge/macOS-000000?logo=apple&logoColor=F0F0F0"/>
 <img src="https://custom-icon-badges.demolab.com/badge/Windows-0078D6?logo=windows11&logoColor=white"/>

</div>
<br/>

Native Raycast control surface for Codex App, Codex CLI, Claude Code, and OpenCode App/CLI on macOS and Windows. Local-first, with no separate raygent account.

raygent keeps the fast, keyboard-first shape of Raycast while exposing current and past coding-agent threads, live state, messages, file totals, replies, and native handoff.

> [!IMPORTANT]
> This extension is still in development and neither feature complete nor stable.

<img src="assets/screenshot.png"/>

## Current state

- Choose enabled agents during first-run onboarding or later in extension settings, then browse their history in one project-grouped view or in dedicated source views, including archived Codex and OpenCode sessions.
- Browse Codex threads from ChatGPT remote hosts in the dedicated **raygent remote** command. Catalog entries remain visible while disconnected; when ChatGPT owns a connected host, raygent can load the live conversation, reply, steer, stop, and handle approvals or questions.
- Start harness-specific tasks with a project, task name, local context, and model, effort or variant, and permission choices discovered from the installed tools.
- Track live `Working`, `Needs approval`, `Needs input`, `Ready`, `Idle`, and `Error` states. Tasks needing attention are prioritized in the main list and monitored from the macOS menu-bar Attention Center, where thread clicks can open in raygent (the default), Codex App, or the corresponding CLI session in Terminal; OpenCode defaults to its CLI session.
- Read live, newest-first conversations and reply to idle sessions, steer supported running turns, stop work, approve Codex requests, and answer Codex questions without leaving Raycast.
- Inspect tool activity, command output, reasoning summaries, changed files, Codex diffs, and repository status without cluttering the conversation feed.
- Stream Claude Code and OpenCode turns started by raygent, and continue their idle sessions using persisted session IDs.
- Resume Codex CLI, Claude Code, and OpenCode in Terminal on macOS or PowerShell on Windows. If a live session already has a terminal, raygent focuses that window instead of opening a duplicate.
- Open Codex threads and OpenCode projects in their desktop apps, with the Codex app-server providing history and fallback control for threads not owned by the desktop app.
- Inspect quota and usage in **raygent usage**: a per-agent dashboard with CodexBar-style quota bars and recent activity charts, live Codex account limits, local Codex and Claude token totals with API-equivalent USD cost estimates by model, and OpenCode session, model, token, cache, and recorded provider-cost totals. Estimates use standard public [OpenAI](https://developers.openai.com/api/docs/pricing/) and [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing) API prices; they are not billed spend. The same complete values are included in diagnostics.
- Export transcripts, build focused cross-agent handoffs, and run diagnostics for executables, desktop apps, local history, app-server, and desktop IPC connections.

## Requirements

- macOS or Windows
- [Raycast](https://www.raycast.com/) with extension development enabled
- The current ChatGPT/Codex desktop app, or a compatible `codex` CLI
- For remote Codex threads, a remote host configured in ChatGPT; ChatGPT must be running and connected for live messages and control
- Claude Code for Claude session replies and Terminal resume; history browsing works from `~/.claude/projects`
- OpenCode CLI for OpenCode history, replies, and Terminal resume; OpenCode Desktop for native app handoff
- Node.js 22.22.2 or newer for development

The Attention Center menu-bar extra is available on macOS. Raycast does not currently expose menu-bar commands on Windows; the main **raygent** command still groups tasks needing attention at the top of the list.

## Install for development

```bash
npm install
npm run dev
```

Open Raycast and run **raygent**. `npm run dev` imports the commands and keeps them hot-reloaded.
After a Raycast update, run `npm run dev` again if a command reports **Missing executable**; this rebuilds and re-registers the development extension.

If Codex is installed somewhere unusual, set **Codex Executable** in Raycast → Extensions → raygent. The default lookup order is:

1. Configured preference
2. On macOS, the Codex desktop runtime, followed by common CLI locations and `PATH`
3. On Windows, the standalone/npm CLI, followed by the Codex desktop runtime and `PATH`; both use the same Codex history

Claude Code lookup order:

1. Configured **Claude Code Executable** preference
2. `~/.local/bin/claude` (`claude.exe` on Windows)
3. The npm global bin directory and `PATH`, plus common Homebrew locations on macOS

Claude history and Terminal resume honor `CLAUDE_CONFIG_DIR` when set.

OpenCode lookup order:

1. Configured **OpenCode Executable** preference
2. `~/.opencode/bin/opencode` and `~/.local/bin/opencode` (`.exe` on Windows)
3. npm, Scoop, Chocolatey, Homebrew, and `PATH` locations appropriate to the current platform

OpenCode Desktop is detected in `/Applications/OpenCode.app` on macOS and standard per-user or Program Files locations on Windows. Native `opencode://` project and new-session deep links work on both platforms when the app is registered.

## Architecture

raygent uses local transports plus ChatGPT's authenticated remote-host bridge:

- **Codex app-server JSON-RPC** provides typed thread listing, persisted history, idle-thread resume, and a message/turn protocol.
- **Codex desktop IPC** attaches as a follower to threads currently owned by the desktop app. It receives snapshots and patches, then routes steering, interruption, approvals, and user input back to the owner through a user-owned Unix socket on macOS or a local named pipe on Windows.
- **ChatGPT remote-host catalog and desktop bridge** read the local thread catalog in `~/.codex/sqlite` without modifying it, then use the same host-aware desktop follower connection for live history and control. ChatGPT owns the remote connection and authentication; raygent does not read or copy relay credentials.
- **Claude Code JSONL history** provides local session discovery, titles, chat messages, models, hidden tool activity, and Edit/Write file totals. An incremental cache and recursive file watcher avoid rescanning unchanged histories. Idle sessions resume through the installed Claude Code CLI.
- **OpenCode CLI and SQLite history** use the documented `db`, `export`, `models`, and JSON `run` commands for all-project discovery, conversations, active-state hints, activity, file totals, streaming, replies, interruption, and Terminal resume. OpenCode Desktop and CLI share this local history; native deep links open the corresponding project or a prefilled new-session draft in the app.

Usage collection never stores or forwards agent credentials. Codex account values are requested through the locally authenticated app-server; model-level tokens and API-cost estimates come from local Codex JSONL histories. Claude plan quotas are requested from Anthropic using the existing local Claude Code login, with its access token held only in memory for that request; cached quota snapshots contain values and reset times, never tokens. Claude Code estimates come from local transcript token classes, OpenCode reports the provider cost already stored in its shared database, and OpenCode provider quotas remain provider-specific.

The desktop IPC bridge is deliberately isolated in [`src/codex/desktop-ipc-client.ts`](src/codex/desktop-ipc-client.ts). It verifies Unix-socket ownership on macOS and connects to Codex's OS-protected local named pipe on Windows. No account tokens or credentials are read, stored, or forwarded.

The app-server API is currently marked experimental by Codex, and the desktop follower protocol and remote-host catalog are not public compatibility contracts. A ChatGPT/Codex app update may require a small adapter or protocol-version update.

## Development

```bash
npm test
npm run lint
npm run build
```

`npm run build` creates the production bundle under `dist/`.

## Current limits

- Remote-host support currently covers Codex through ChatGPT. Claude Code and OpenCode remote-host catalogs are not supported.
- Disconnected Codex remote threads are catalog-only. Live messages, status, replies, steering, interruption, approvals, and questions require ChatGPT to be running with that host connected.
- The menu-bar Attention Center is macOS-only because Raycast menu-bar commands are unavailable on Windows; attention grouping remains available in the main list.
- Context handling varies by harness: Codex receives native file and image mentions, OpenCode CLI receives `--file` attachments, and Claude Code or OpenCode App receive selected paths in the prompt.
- Claude Code and OpenCode sessions already active outside raygent are read-only to avoid concurrent writers. Resume them in their existing terminal or app; raygent-started turns remain streamable and stoppable.
- Claude tasks default to `acceptEdits`, while OpenCode CLI uses its own defaults unless **Auto-Approve Allowed Actions** is selected. Interactive approval or question flows for either harness must continue in Terminal or OpenCode App.
- OpenCode App's public deep link can select a project and prefill a prompt, but cannot submit it or configure the model, variant, title, attachments, or permissions. Use OpenCode CLI for a fully configured immediate start.
- Claude file totals come from recorded `Edit` and `Write` tool calls. Exact line totals appear for `Edit`; `Write` and shell-driven changes cannot provide reliable line deltas.
