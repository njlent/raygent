import type { ThreadStatus } from "../codex/types";
import { effectiveDesktopListStatus } from "../codex/desktop-ipc-client";
import { projectName } from "./platform";
import type { AgentSource } from "./source";

export type AttentionActivityEntry = {
  key: string;
  updatedAt: number;
  status: ThreadStatus;
};

export type RecentActivity = Record<string, number>;

export type AttentionThreadAction = "raygent" | "agent";

export type AttentionThreadTarget = "raygent" | "codex-app" | "terminal";

export function attentionThreadTarget(
  source: AgentSource,
  action?: AttentionThreadAction,
): AttentionThreadTarget {
  if (action !== "agent") return "raygent";
  if (source === "codex-app" || source === "codex-remote") return "codex-app";
  return "terminal";
}

export function isActiveEntry(entry: AttentionActivityEntry): boolean {
  return entry.status.type === "active";
}

export function shouldOpenClaudeInTerminal(source: AgentSource, status: ThreadStatus): boolean {
  return source === "claude-code" && status.type === "active" && status.activeFlags.length > 0;
}

export function effectiveAttentionStatus(
  persisted: ThreadStatus,
  desktop?: ThreadStatus,
): ThreadStatus {
  if (desktop?.type === "active") return desktop;
  if (persisted.type === "active") return persisted;
  return effectiveDesktopListStatus(persisted, desktop, desktop);
}

export function updateRecentActivity(
  entries: AttentionActivityEntry[],
  previous: RecentActivity,
): RecentActivity {
  const next = { ...previous };
  for (const entry of entries) {
    if (!isActiveEntry(entry)) continue;
    next[entry.key] = Math.max(next[entry.key] ?? 0, entry.updatedAt);
  }
  return Object.fromEntries(
    Object.entries(next)
      .sort(([, left], [, right]) => right - left)
      .slice(0, 200),
  );
}

export function selectAttentionEntries<T extends AttentionActivityEntry>(
  entries: T[],
  recent: RecentActivity,
  recentCount: number,
): { active: T[]; recent: T[] } {
  const active = entries.filter(isActiveEntry).sort((left, right) => {
    const leftAttention = left.status.type === "active" && left.status.activeFlags.length > 0;
    const rightAttention = right.status.type === "active" && right.status.activeFlags.length > 0;
    return Number(rightAttention) - Number(leftAttention) || right.updatedAt - left.updatedAt;
  });
  const activeKeys = new Set(active.map((entry) => entry.key));
  const previous = recentCount
    ? entries
        .filter((entry) => !activeKeys.has(entry.key) && recent[entry.key] !== undefined)
        .sort(
          (left, right) =>
            (recent[right.key] ?? right.updatedAt) - (recent[left.key] ?? left.updatedAt),
        )
        .slice(0, recentCount)
    : [];
  return { active, recent: previous };
}

export function visibleAttentionEntries<T>(
  entries: T[],
  cachedEntries: T[],
  isLoading: boolean,
): T[] {
  return isLoading && entries.length === 0 ? cachedEntries : entries;
}

export function groupAttentionEntriesByProject<T extends { cwd: string }>(
  entries: T[],
): Array<[string, T[]]> {
  const groups = entries.reduce((result, entry) => {
    const group = result.get(entry.cwd) ?? [];
    group.push(entry);
    result.set(entry.cwd, group);
    return result;
  }, new Map<string, T[]>());
  return [...groups.entries()].sort(([left], [right]) => {
    const leftName = projectName(left);
    const rightName = projectName(right);
    return leftName.localeCompare(rightName) || left.localeCompare(right);
  });
}
