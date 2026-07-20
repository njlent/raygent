import type { ThreadStatus } from "../codex/types";

export type OpenCodeMessage = {
  id: string;
  turnId: string;
  role: "user" | "assistant";
  label: string;
  text: string;
  timestamp: number | null;
};

export type OpenCodeFileChange = {
  turnId: string;
  path: string;
  additions: number;
  deletions: number;
  diff?: string;
};

export type OpenCodeThread = {
  id: string;
  title: string;
  preview: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  status: ThreadStatus;
  archived?: boolean;
  model?: string;
  agent?: string;
  messages: OpenCodeMessage[];
  activities: Array<{
    turnId: string;
    label: string;
    kind: "reasoning" | "tool";
    detail?: string;
  }>;
  fileChanges: OpenCodeFileChange[];
};

export type OpenCodeExport = {
  info?: {
    id?: string;
    directory?: string;
    title?: string;
    agent?: string;
    model?: { id?: string; providerID?: string; variant?: string };
    time?: { created?: number; updated?: number; archived?: number };
  };
  messages?: Array<{
    info?: {
      id?: string;
      role?: string;
      parentID?: string;
      modelID?: string;
      providerID?: string;
      agent?: string;
      finish?: string;
      time?: { created?: number; completed?: number };
    };
    parts?: Array<Record<string, unknown>>;
  }>;
};
