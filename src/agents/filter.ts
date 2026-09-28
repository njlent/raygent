import type { ThreadStatus } from "../codex/types";
import type { AgentSource } from "./source";

export type ThreadFilter =
  "all" | "working" | "attention" | "idle" | AgentSource | `project:${string}`;

export function matchesThreadFilter(
  entry: { source: AgentSource; status: ThreadStatus; cwd?: string },
  filter: ThreadFilter,
): boolean {
  if (filter === "working")
    return entry.status.type === "active" && entry.status.activeFlags.length === 0;
  if (filter === "attention")
    return entry.status.type === "active" && entry.status.activeFlags.length > 0;
  if (filter === "idle") return entry.status.type !== "active";
  if (
    filter === "codex-app" ||
    filter === "codex-cli" ||
    filter === "codex-remote" ||
    filter === "claude-code" ||
    filter === "opencode"
  )
    return entry.source === filter;
  if (filter.startsWith("project:")) return entry.cwd === filter.slice("project:".length);
  return true;
}
