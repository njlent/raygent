/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {
  /** Codex Executable - Optional path to a Codex CLI binary. The desktop app bundle is detected automatically. */
  "codexExecutable"?: string,
  /** Claude Code Executable - Optional path to the Claude Code binary. Common install locations are detected automatically. */
  "claudeExecutable"?: string,
  /** Thread Limit - Maximum number of recent threads loaded into Raycast. */
  "threadLimit": "25" | "50" | "100",
  /** Include Subagents - Show spawned subagent threads in the main list. */
  "includeSubagents": boolean
}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `threads` command */
  export type Threads = ExtensionPreferences & {}
  /** Preferences accessible in the `codex-app` command */
  export type CodexApp = ExtensionPreferences & {}
  /** Preferences accessible in the `codex-cli` command */
  export type CodexCli = ExtensionPreferences & {}
  /** Preferences accessible in the `claude-code` command */
  export type ClaudeCode = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `threads` command */
  export type Threads = {}
  /** Arguments passed to the `codex-app` command */
  export type CodexApp = {}
  /** Arguments passed to the `codex-cli` command */
  export type CodexCli = {}
  /** Arguments passed to the `claude-code` command */
  export type ClaudeCode = {}
}
