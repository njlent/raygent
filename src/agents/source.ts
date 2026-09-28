import { Image } from "@raycast/api";

import type { CodexThread } from "../codex/types";

export type AgentSource = "codex-app" | "codex-cli" | "codex-remote" | "claude-code" | "opencode";

export function codexThreadSource(thread: Pick<CodexThread, "source">): AgentSource {
  return thread.source === "cli" || thread.source === "exec" ? "codex-cli" : "codex-app";
}

export function sourceLabel(source: AgentSource): string {
  if (source === "codex-app") return "Codex App";
  if (source === "codex-cli") return "Codex CLI";
  if (source === "codex-remote") return "Codex Remote";
  if (source === "opencode") return "OpenCode";
  return "Claude Code";
}

export function sourceIcon(source: AgentSource): Image.ImageLike {
  if (source === "opencode") return { source: "opencode.png" };
  if (source === "claude-code") return { source: "claude.svg" };
  return { source: "codex.png" };
}
