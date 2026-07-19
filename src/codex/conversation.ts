import type {
  CodexThread,
  DesktopConversationState,
  FileChange,
  LiveThread,
  ThreadItem,
  Turn,
  UserInput,
} from "./types";

export type ChatMessage = {
  id: string;
  turnId: string;
  role: "user" | "assistant";
  label: string;
  text: string;
  startedAt: number | null;
};

export type FileChangeStats = {
  files: number;
  additions: number;
  deletions: number;
};

const MAX_ACTIVITY_ITEMS = 200;
const MAX_ACTIVITY_FIELD_CHARS = 12_000;
const MAX_ACTIVITY_ITEM_CHARS = 24_000;
const MAX_ACTIVITY_REPORT_BODY_CHARS = 480_000;

export function desktopTurns(state: DesktopConversationState): Turn[] {
  const entities = Object.values(state.turnHistory?.history?.entitiesByKey ?? {});
  return entities
    .filter((entity) => entity.params?.input || entity.items?.length)
    .sort((a, b) => (a.turnStartedAtMs ?? 0) - (b.turnStartedAtMs ?? 0))
    .map((entity, index) => {
      const items = [...(entity.items ?? [])];
      const hasUserMessage = items.some((item) => item.type === "userMessage");
      if (!hasUserMessage && entity.params?.input) {
        items.unshift({
          type: "userMessage",
          id: entity.params.clientUserMessageId ?? `desktop-user-${index}`,
          content: entity.params.input,
        });
      }
      return {
        id: entity.turnId ?? `desktop-turn-${index}`,
        items,
        status: entity.status ?? "completed",
        error: entity.error ?? null,
        startedAt: entity.turnStartedAtMs ? entity.turnStartedAtMs / 1000 : null,
        completedAt: null,
        durationMs: entity.durationMs ?? null,
      };
    });
}

export function userInputText(input: UserInput[]): string {
  return input
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "localImage" || part.type === "image") return "_[Image attachment]_";
      if (part.type === "skill") return `_Skill: ${part.name}_`;
      return `_${part.name}_`;
    })
    .join("\n\n")
    .trim();
}

export function conversationTurns(thread: CodexThread, live?: LiveThread): Turn[] {
  return live ? desktopTurns(live.state) : thread.turns;
}

export function conversationMessages(thread: CodexThread, live?: LiveThread): ChatMessage[] {
  return conversationTurns(thread, live)
    .flatMap((turn) =>
      turn.items.flatMap((item, index): ChatMessage[] => {
        const base = {
          id: `${turn.id}:${item.id ?? index}`,
          turnId: turn.id,
          startedAt: turn.startedAt,
        };
        if (item.type === "userMessage") {
          const text = userInputText(item.content ?? []);
          return text ? [{ ...base, role: "user" as const, label: "You", text }] : [];
        }
        if (item.type === "agentMessage") {
          const text = item.text?.trim();
          if (!text) return [];
          return [
            {
              ...base,
              role: "assistant" as const,
              label: item.phase === "commentary" ? "Codex · update" : "Codex",
              text,
            },
          ];
        }
        if (item.type === "plan" && item.text?.trim()) {
          return [
            {
              ...base,
              role: "assistant" as const,
              label: "Codex · plan",
              text: item.text.trim(),
            },
          ];
        }
        if (item.type === "error") {
          return [
            {
              ...base,
              role: "assistant" as const,
              label: "Codex · error",
              text: item.message ?? "The turn failed.",
            },
          ];
        }
        return [];
      }),
    )
    .reverse();
}

export function messagePreview(message: Pick<ChatMessage, "text">): string {
  const plain = message.text
    .replace(/```[\s\S]*?```/g, " code ")
    .replace(/[`*_>#\-[\]()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain || "Attachment";
}

export function renderMessageMarkdown(message: ChatMessage, loadError?: string): string {
  return [loadError ? `> ⚠️ ${loadError}` : null, message.text].filter(Boolean).join("\n\n");
}

function diffLineCount(diff: string): number {
  const lines = diff.split("\n");
  return lines.at(-1) === "" ? lines.length - 1 : lines.length;
}

function changeLineStats(change: FileChange): Pick<FileChangeStats, "additions" | "deletions"> {
  const diff = change.diff ?? "";
  if (change.kind?.type === "add") return { additions: diffLineCount(diff), deletions: 0 };
  if (change.kind?.type === "delete") return { additions: 0, deletions: diffLineCount(diff) };
  return diff.split("\n").reduce(
    (stats, line) => {
      if (line.startsWith("+") && !line.startsWith("+++")) stats.additions += 1;
      if (line.startsWith("-") && !line.startsWith("---")) stats.deletions += 1;
      return stats;
    },
    { additions: 0, deletions: 0 },
  );
}

export function fileChangeStats(
  thread: CodexThread,
  live?: LiveThread,
  turnId?: string,
): FileChangeStats {
  const paths = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const turn of conversationTurns(thread, live)) {
    if (turnId && turn.id !== turnId) continue;
    for (const item of turn.items) {
      if (item.type !== "fileChange") continue;
      for (const change of item.changes ?? []) {
        if (change.path) paths.add(change.path);
        const stats = changeLineStats(change);
        additions += stats.additions;
        deletions += stats.deletions;
      }
    }
  }
  return { files: paths.size, additions, deletions };
}

function truncateText(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}\n… [truncated]`;
}

function truncateInline(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}…`;
}

function activityLabel(item: ThreadItem): string | null {
  if (item.type === "commandExecution") {
    return `⌘ ${truncateInline(item.command ?? "Command", 200)} · ${item.status ?? "finished"}`;
  }
  if (item.type === "fileChange") {
    const count = item.changes?.length ?? 0;
    return `${count} file${count === 1 ? "" : "s"} changed · ${item.status ?? "updated"}`;
  }
  if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
    return `${item.server ? `${item.server} / ` : ""}${item.tool ?? "Tool call"} · ${item.status ?? "finished"}`;
  }
  if (item.type === "reasoning") return item.summary?.at(-1) ?? "Reasoning";
  return null;
}

function fenced(language: string, value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text ? `\`\`\`${language}\n${truncateText(text, MAX_ACTIVITY_FIELD_CHARS)}\n\`\`\`` : "";
}

function activityMarkdown(item: ThreadItem): string | null {
  const label = activityLabel(item);
  if (!label) return null;
  const blocks = [`#### ${label}`];
  let length = blocks[0].length;
  let accepting = true;
  const append = (block: string) => {
    if (!block || !accepting) return accepting;
    const nextLength = length + 2 + block.length;
    if (nextLength > MAX_ACTIVITY_ITEM_CHARS) {
      const notice = "_Additional details omitted._";
      if (length + 2 + notice.length <= MAX_ACTIVITY_ITEM_CHARS) {
        blocks.push(notice);
        length += 2 + notice.length;
      }
      accepting = false;
      return false;
    }
    blocks.push(block);
    length = nextLength;
    return true;
  };
  if (item.type === "commandExecution") {
    if (item.cwd) append(`Working directory: \`${truncateText(item.cwd, 1_000)}\``);
    if (item.command) append(fenced("sh", item.command));
    if (item.aggregatedOutput) append(fenced("text", item.aggregatedOutput));
    if (item.exitCode !== undefined && item.exitCode !== null)
      append(`Exit code: \`${item.exitCode}\``);
  } else if (item.type === "fileChange") {
    for (const change of item.changes ?? []) {
      if (
        !append(
          `**${change.kind?.type ?? "update"}** \`${truncateText(change.path ?? "unknown file", 1_000)}\``,
        )
      )
        break;
      if (change.diff && !append(fenced("diff", change.diff))) break;
    }
  } else if (item.type === "mcpToolCall" || item.type === "dynamicToolCall") {
    if (item.summary) append(fenced("text", JSON.stringify(item.summary, null, 2)));
  } else if (item.type === "reasoning") {
    const details = item.summary ?? [];
    for (const detail of details) {
      if (!append(truncateText(detail, MAX_ACTIVITY_FIELD_CHARS))) break;
    }
  }
  return blocks.filter(Boolean).join("\n\n");
}

export function hiddenActivityCount(thread: CodexThread, live?: LiveThread): number {
  return conversationTurns(thread, live).reduce(
    (count, turn) => count + turn.items.filter((item) => activityLabel(item) !== null).length,
    0,
  );
}

export function renderHiddenActivityMarkdown(thread: CodexThread, live?: LiveThread): string {
  const turns = conversationTurns(thread, live);
  const total = hiddenActivityCount(thread, live);
  const sections: string[] = [];
  let bodyLength = 0;
  let shown = 0;

  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const turn = turns[turnIndex];
    const activities: string[] = [];
    const time = turn.startedAt ? new Date(turn.startedAt * 1_000).toLocaleString() : turn.id;
    const heading = `### Turn · ${time}`;
    let sectionLength = heading.length;

    for (let itemIndex = turn.items.length - 1; itemIndex >= 0; itemIndex -= 1) {
      if (shown >= MAX_ACTIVITY_ITEMS) break;
      const activity = activityMarkdown(turn.items[itemIndex]);
      if (!activity) continue;
      const projected =
        bodyLength + (sections.length ? 9 : 0) + sectionLength + 2 + activity.length;
      if (projected > MAX_ACTIVITY_REPORT_BODY_CHARS) break;
      activities.push(activity);
      sectionLength += 2 + activity.length;
      shown += 1;
    }

    if (activities.length) {
      const section = `${heading}\n\n${activities.join("\n\n")}`;
      sections.push(section);
      bodyLength += (sections.length > 1 ? 9 : 0) + section.length;
    }
    if (shown >= MAX_ACTIVITY_ITEMS || bodyLength >= MAX_ACTIVITY_REPORT_BODY_CHARS) break;
  }

  const description =
    shown < total
      ? `> Showing the latest ${shown} of ${total} hidden events. Large details are truncated for memory safety.`
      : "> Commands, output, file diffs, reasoning summaries, and tool calls.";
  return [
    "# Activity inspector",
    description,
    sections.length ? sections.join("\n\n---\n\n") : "_No hidden activity._",
  ].join("\n\n");
}
