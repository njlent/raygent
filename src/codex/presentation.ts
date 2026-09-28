import { Color, Icon, Image } from "@raycast/api";

import { conversationTurns } from "./conversation";
import type { CodexThread, DesktopRequest, LiveThread, ThreadStatus } from "./types";
import { effectiveDesktopDetailStatus } from "./desktop-ipc-client";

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

export function effectiveStatus(
  thread: CodexThread,
  live?: LiveThread,
  launchedStatus?: ThreadStatus,
): ThreadStatus {
  return effectiveDesktopDetailStatus(
    thread.status,
    live?.state.threadRuntimeStatus,
    launchedStatus,
  );
}

export function pendingDesktopRequests(live?: LiveThread): DesktopRequest[] {
  return live?.state.requests ?? [];
}

export function latestActiveTurnId(thread: CodexThread, live?: LiveThread): string | null {
  const turns = conversationTurns(thread, live);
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
