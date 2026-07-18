import { Color, Icon, Image } from "@raycast/api";

import type {
  CodexThread,
  DesktopConversationState,
  DesktopRequest,
  LiveThread,
  ThreadItem,
  ThreadStatus,
  Turn,
  UserInput,
} from "./types";

export type StatusPresentation = {
  label: string;
  icon: Image.Source;
  color: Color;
  rank: number;
};

export function presentStatus(status: ThreadStatus): StatusPresentation {
  if (status.type === "active" && status.activeFlags.includes("waitingOnApproval")) {
    return { label: "Needs approval", icon: Icon.ExclamationMark, color: Color.Orange, rank: 0 };
  }
  if (status.type === "active" && status.activeFlags.includes("waitingOnUserInput")) {
    return { label: "Needs input", icon: Icon.QuestionMarkCircle, color: Color.Orange, rank: 0 };
  }
  if (status.type === "active") {
    return { label: "Working", icon: Icon.CircleProgress, color: Color.Green, rank: 1 };
  }
  if (status.type === "systemError") {
    return { label: "Error", icon: Icon.ExclamationMark, color: Color.Red, rank: 2 };
  }
  if (status.type === "idle") {
    return { label: "Ready", icon: Icon.CheckCircle, color: Color.Blue, rank: 3 };
  }
  return { label: "Idle", icon: Icon.Circle, color: Color.SecondaryText, rank: 4 };
}

export function threadTitle(thread: Pick<CodexThread, "name" | "preview">): string {
  const title = thread.name?.trim() || thread.preview.trim().split("\n")[0];
  return title || "Untitled thread";
}

export function effectiveStatus(thread: CodexThread, live?: LiveThread): ThreadStatus {
  return live?.state.threadRuntimeStatus ?? thread.status;
}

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

function escapeHeading(text: string): string {
  return text.replaceAll("\n", " ").trim();
}

function userInputText(input: UserInput[]): string {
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

function itemMarkdown(item: ThreadItem): string | null {
  switch (item.type) {
    case "userMessage":
      return `## You\n\n${userInputText(item.content ?? [])}`;
    case "agentMessage": {
      const phase = item.phase === "commentary" ? "Codex · update" : "Codex";
      return `## ${phase}\n\n${item.text ?? ""}`;
    }
    case "plan":
      return `### Plan\n\n${item.text ?? ""}`;
    case "commandExecution": {
      const status = item.status === "inProgress" ? "running" : (item.status ?? "finished");
      const output = item.aggregatedOutput?.trim();
      const clipped = output && output.length > 2_000 ? `…${output.slice(-2_000)}` : output;
      return [
        `### ⌘ Command · ${status}`,
        `\`${escapeHeading(item.command ?? "command")}\``,
        clipped ? `\n\`\`\`text\n${clipped}\n\`\`\`` : null,
      ]
        .filter(Boolean)
        .join("\n\n");
    }
    case "fileChange":
      return `### File changes · ${item.status ?? "updated"}`;
    case "mcpToolCall":
    case "dynamicToolCall":
      return `### Tool · ${item.server ? `${item.server} / ` : ""}${item.tool ?? "call"}\n\n_${item.status ?? "working"}_`;
    case "reasoning":
      return item.summary?.length ? `> ${item.summary.join("\n> ")}` : null;
    case "error":
      return `> **Error:** ${item.message ?? "The turn failed."}`;
    default:
      return null;
  }
}

export function renderConversationMarkdown(
  thread: CodexThread,
  live?: LiveThread,
  loadError?: string,
): string {
  const status = presentStatus(effectiveStatus(thread, live));
  const turns = live ? desktopTurns(live.state) : thread.turns;
  const blocks = turns.flatMap((turn) => turn.items.map(itemMarkdown).filter(Boolean));
  const statusLine =
    status.label === "Working"
      ? "> 🟢 **Codex is working…** This view updates live."
      : status.label.startsWith("Needs")
        ? `> 🟠 **${status.label}.** Use the actions below to continue.`
        : `> **${status.label}**`;
  return [
    `# ${threadTitle(thread)}`,
    statusLine,
    loadError ? `> ⚠️ ${loadError}` : null,
    blocks.length ? blocks.join("\n\n---\n\n") : "_No messages loaded yet._",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function pendingDesktopRequests(live?: LiveThread): DesktopRequest[] {
  return live?.state.requests ?? [];
}

export function latestActiveTurnId(thread: CodexThread, live?: LiveThread): string | null {
  const turns = live ? desktopTurns(live.state) : thread.turns;
  return [...turns].reverse().find((turn) => turn.status === "inProgress")?.id ?? null;
}

export function requestSummary(request: DesktopRequest): string {
  const params = request.params;
  if (request.method === "item/commandExecution/requestApproval") {
    return typeof params.command === "string" ? params.command : "Run a command";
  }
  if (request.method === "item/fileChange/requestApproval") return "Apply file changes";
  if (request.method === "item/tool/requestUserInput") {
    const questions = params.questions;
    if (Array.isArray(questions) && questions[0] && typeof questions[0] === "object") {
      const question = (questions[0] as Record<string, unknown>).question;
      if (typeof question === "string") return question;
    }
    return "Codex needs your input";
  }
  return request.method;
}
