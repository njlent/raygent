/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {
  /** Enabled Agents - Choose the installed agents that raygent should load and monitor. */
  "enableCodexApp": boolean,
  /**  -  */
  "enableCodexCli": boolean,
  /** Codex Executable - Optional Codex command or executable path. Common CLI and desktop runtime locations are detected automatically. */
  "codexExecutable"?: string,
  /**  -  */
  "enableClaudeCode": boolean,
  /** Claude Code Executable - Optional path to the Claude Code binary. Common install locations are detected automatically. */
  "claudeExecutable"?: string,
  /**  -  */
  "enableOpenCode": boolean,
  /** OpenCode Executable - Optional path to the OpenCode CLI. Common macOS and Windows install locations are detected automatically. */
  "opencodeExecutable"?: string,
  /** Thread Limit - Maximum number of recent threads loaded into Raycast. */
  "threadLimit": "25" | "50" | "100",
  /** Include Subagents - Show spawned subagent threads in the main list. */
  "includeSubagents": boolean,
  /** Attention Center - Prioritize tasks needing approval or input and show the menu-bar monitor. */
  "attentionCenter": boolean,
  /** Attention Center Thread Click - Choose whether clicking a thread opens it in raygent or in its agent app or terminal. */
  "attentionThreadAction": "raygent" | "agent",
  /** Agent Notifications - Notify when tasks need attention, complete, or fail. */
  "attentionNotifications": boolean,
  /** Recent Active Threads - Number of previously active threads kept in the Attention Center menu. */
  "attentionRecentCount": "0" | "3" | "5" | "10",
  /** Project Grouping - Group the unified thread list by working directory instead of one timeline. */
  "groupByProject": boolean
}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `threads` command */
  export type Threads = ExtensionPreferences & {}
  /** Preferences accessible in the `remote` command */
  export type Remote = ExtensionPreferences & {}
  /** Preferences accessible in the `codex-app` command */
  export type CodexApp = ExtensionPreferences & {}
  /** Preferences accessible in the `codex-cli` command */
  export type CodexCli = ExtensionPreferences & {}
  /** Preferences accessible in the `claude-code` command */
  export type ClaudeCode = ExtensionPreferences & {}
  /** Preferences accessible in the `opencode` command */
  export type Opencode = ExtensionPreferences & {}
  /** Preferences accessible in the `new-task` command */
  export type NewTask = ExtensionPreferences & {}
  /** Preferences accessible in the `usage` command */
  export type Usage = ExtensionPreferences & {}
  /** Preferences accessible in the `diagnostics` command */
  export type Diagnostics = ExtensionPreferences & {}
  /** Preferences accessible in the `attention-center` command */
  export type AttentionCenter = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `threads` command */
  export type Threads = {}
  /** Arguments passed to the `remote` command */
  export type Remote = {}
  /** Arguments passed to the `codex-app` command */
  export type CodexApp = {}
  /** Arguments passed to the `codex-cli` command */
  export type CodexCli = {}
  /** Arguments passed to the `claude-code` command */
  export type ClaudeCode = {}
  /** Arguments passed to the `opencode` command */
  export type Opencode = {}
  /** Arguments passed to the `new-task` command */
  export type NewTask = {}
  /** Arguments passed to the `usage` command */
  export type Usage = {}
  /** Arguments passed to the `diagnostics` command */
  export type Diagnostics = {}
  /** Arguments passed to the `attention-center` command */
  export type AttentionCenter = {}
}

