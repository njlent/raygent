# Changelog

## [Unreleased]

- Added a `raygent usage` dashboard with CodexBar-style quota bars and recent activity charts, live Codex account quota and token activity, live Claude Code plan limits from the existing local login plus deduplicated transcript usage, and OpenCode session, model, token, cache, and cost totals; diagnostics now displays the same complete values.
- Fixed usage dashboard bars and activity charts to use platform-appropriate detail-pane dimensions, with compact Windows visuals, full-width macOS visuals, and cache-busted refreshes.
- Tightened vertical spacing above and below usage quota bars.
- Fixed Claude plan quota collection on macOS by reading Claude Code's current OAuth Keychain service.
- Fixed Codex desktop diagnostics for Microsoft Store/MSIX installations and treated a successful desktop IPC handshake as authoritative when Windows does not expose the package path.
- Reworked diagnostics into a native, agent-grouped Raycast list with an overall health summary, status tags, and structured details for each check.
- Changed the project license from MIT to Apache 2.0.
- Added first-run and extension-setting controls for enabling Codex App, Codex CLI, Claude Code, and OpenCode independently; disabled agents are omitted from history, monitoring, diagnostics, task creation, and handoffs.
- Focused the terminal window already hosting a live Codex, Claude Code, or OpenCode session when resuming, instead of always opening a new terminal, on macOS (Terminal and iTerm2 tab matching by tty) and Windows (console-window focus through the hosting terminal).
- Showed open Claude Code sessions resting at the prompt as Ready instead of Working, and flagged sessions blocked on a terminal prompt as Needs Input, by reading the session status Claude Code records; open sessions stay read-only in Raycast either way.
- Resolved Windows npm OpenCode shims to their native executable so background history refreshes no longer flash PowerShell windows, retried transient incomplete history JSON once, and avoided unchanged idle-session rerenders.
- Added macOS and Windows OpenCode App/CLI support with shared-history discovery, a dedicated command and unified source, app deep links, CLI task creation and resume, streamed replies, interruption, models and variants, attachments, active-state hints, activity and file totals, cross-agent handoff, diagnostics, and native branding.
- Replaced every Raycast command icon with one native-style indigo Raygent badge and white prism mark.
- Added Windows support with native Codex desktop named-pipe following, cross-platform executable discovery, process launching, terminal resume, Git inspection, Claude activity detection, paths, shortcuts, and diagnostics.
- Preferred the standalone Codex CLI for Windows app-server connections and launched npm installs through their native binary without shell or JavaScript launcher windows inside Raycast's hardened host, while retaining desktop IPC for live app threads and the app-managed runtime as a fallback.
- Fixed Resume in Terminal on Windows by opening a single normal PowerShell console with the thread command, and resumed Claude sessions from their original project directory even when their latest history used a nested working directory.
- Waited for Codex connection and desktop status probes before publishing Attention Center state, with faster foreground and background refreshes.
- Grouped Attention Center tasks by project while keeping written state/source labels and state icons on each row.
- Added a system-tinted prism idle icon and outlined working indicator to the Attention Center menu-bar item.
- Rebuilt the Attention Center around live active tasks, configurable recent-active history, project grouping, and direct thread opening inside raygent.
- Prevented live-thread out-of-memory crashes by generating exports and bounded activity reports only when opened or copied.
- Expanded approval rows with structured request context and the full thread state, changes, project, Git, model, and transport metadata.
- Restored Return in the overview to always open a thread instead of approving it.
- Preserved the lightweight last-known Codex App `Ready` state after its row loses focus.
- Kept active Codex App task states live after their rows lose focus, without retaining completed snapshots.
- Fixed Attention Center updates for new approval requests and added direct approval actions and shortcuts in raygent.
- Enabled unified-list project grouping by default while keeping it configurable.
- Fixed unified-list memory growth from retaining Codex desktop snapshots after moving selection.
- Distinguished Codex App, Codex CLI, and Claude Code when starting tasks, with live harness-specific model, effort, and permission discovery.
- Added incremental Claude history watching, lazy Codex desktop following, diagnostics, configurable attention and project views, new tasks with attachments, rich activity inspection, Claude streaming, transcript handoff, and repository context.
- Assigned distinct prism, Codex, and Claude icons to the unified and source-specific Raycast commands.
- Added dedicated Codex App, Codex CLI, and Claude Code commands plus a unified date-sorted raygent history with source icons, archived sessions, replies, terminal resume, hidden tools, and file totals.
- Reworked thread view into a stable newest-first chat feed with direct replies, hidden tool activity, and Codex-style file-change totals.
- Initial macOS Raycast extension with live Codex thread states, in-Raycast transcripts, messaging and steering, interruption, approvals, user-input responses, and Codex app handoff.
