import type { ThreadStatus } from "../codex/types";

export type ClaudeMessage = {
  id: string;
  turnId: string;
  role: "user" | "assistant";
  label: string;
  text: string;
  timestamp: number | null;
};

export type ClaudeFileChange = {
  turnId: string;
  path: string;
  additions: number;
  deletions: number;
  lineCountsKnown: boolean;
};

export type ClaudeThread = {
  id: string;
  filePath: string;
  title: string;
  preview: string;
  cwd: string;
  resumeCwd?: string;
  createdAt: number;
  updatedAt: number;
  status: ThreadStatus;
  openElsewhere: boolean;
  model?: string;
  messages: ClaudeMessage[];
  activities: Array<{
    turnId: string;
    label: string;
    kind?: "reasoning" | "tool";
    detail?: string;
  }>;
  fileChanges: ClaudeFileChange[];
};

export type ClaudeHistoryRecord = {
  type?: string;
  sessionId?: string;
  cwd?: string;
  timestamp?: string;
  uuid?: string;
  parentUuid?: string | null;
  aiTitle?: string;
  customTitle?: string;
  isCompactSummary?: boolean;
  isMeta?: boolean;
  promptSource?: string;
  sourceToolUseID?: string;
  isSidechain?: boolean;
  origin?: { kind?: string };
  attachment?: {
    type?: string;
    prompt?: string;
    commandMode?: string;
  };
  lastPrompt?: string;
  toolUseResult?: unknown;
  message?: {
    role?: string;
    model?: string;
    content?: string | Array<Record<string, unknown>>;
  };
};
