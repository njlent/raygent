export type ThreadActiveFlag = "waitingOnApproval" | "waitingOnUserInput";

export type ThreadStatus =
  | { type: "notLoaded" }
  | { type: "idle" }
  | { type: "systemError" }
  | { type: "active"; activeFlags: ThreadActiveFlag[] };

export type UserInput =
  | { type: "text"; text: string; text_elements?: unknown[] }
  | { type: "image"; url: string }
  | { type: "localImage"; path: string }
  | { type: "skill"; name: string; path: string }
  | { type: "mention"; name: string; path: string };

export type FileChange = {
  path?: string;
  kind?: { type?: "add" | "delete" | "update" | string; move_path?: string | null };
  diff?: string;
};

export type ThreadItem = {
  type: string;
  id?: string;
  text?: string;
  phase?: string | null;
  content?: UserInput[];
  command?: string;
  cwd?: string;
  status?: string;
  aggregatedOutput?: string | null;
  exitCode?: number | null;
  changes?: FileChange[];
  server?: string;
  tool?: string;
  summary?: string[];
  message?: string;
  [key: string]: unknown;
};

export type Turn = {
  id: string;
  items: ThreadItem[];
  status: "completed" | "interrupted" | "failed" | "inProgress";
  error: { message?: string } | null;
  startedAt: number | null;
  completedAt: number | null;
  durationMs: number | null;
};

export type CodexThread = {
  id: string;
  parentThreadId: string | null;
  preview: string;
  createdAt: number;
  updatedAt: number;
  recencyAt: number | null;
  status: ThreadStatus;
  cwd: string;
  source: string | Record<string, unknown>;
  name: string | null;
  modelProvider: string;
  turns: Turn[];
  archived?: boolean;
};

export type ThreadListResponse = {
  data: CodexThread[];
  nextCursor: string | null;
};

export type ThreadReadResponse = { thread: CodexThread };

export type JsonRpcId = string | number;

export type AppServerMessage = {
  id?: JsonRpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
};

export type DesktopPatch = {
  op: "add" | "replace" | "remove";
  path: Array<string | number>;
  value?: unknown;
};

export type DesktopRequest = {
  id: JsonRpcId;
  method: string;
  params: Record<string, unknown>;
};

export type DesktopConversationState = {
  id: string;
  title?: string | null;
  cwd?: string | null;
  updatedAt?: number;
  recencyAt?: number;
  threadRuntimeStatus?: ThreadStatus;
  requests?: DesktopRequest[];
  turnHistory?: {
    history?: {
      entitiesByKey?: Record<
        string,
        {
          turnId?: string | null;
          status?: Turn["status"];
          turnStartedAtMs?: number | null;
          durationMs?: number | null;
          error?: { message?: string } | null;
          items?: ThreadItem[];
          params?: { input?: UserInput[]; clientUserMessageId?: string };
        }
      >;
    };
  };
  [key: string]: unknown;
};

export type LiveThread = {
  hostId: string;
  threadId: string;
  ownerClientId: string;
  revision: number;
  state: DesktopConversationState;
};

export type Preferences = {
  codexExecutable?: string;
  claudeExecutable?: string;
  opencodeExecutable?: string;
  enableCodexApp?: boolean;
  enableCodexCli?: boolean;
  enableClaudeCode?: boolean;
  enableOpenCode?: boolean;
  threadLimit: string;
  includeSubagents?: boolean;
  attentionCenter?: boolean;
  attentionThreadAction?: "raygent" | "agent";
  attentionNotifications?: boolean;
  attentionRecentCount?: string;
  groupByProject?: boolean;
};

export type NewTaskOptions = {
  source: NewTaskSource;
  cwd: string;
  prompt: string;
  attachments: string[];
  model?: string;
  effort?: string;
  permission?: string;
  name?: string;
};

export type NewTaskSource = "codex-app" | "codex-cli" | "claude" | "opencode-app" | "opencode-cli";

export type HarnessModelOption = {
  value: string;
  title: string;
  description?: string;
  efforts: string[];
  defaultEffort?: string;
};

export type HarnessOption = { value: string; title: string; description?: string };

export type HarnessCapabilities = {
  models: HarnessModelOption[];
  permissions: HarnessOption[];
  efforts: string[];
};
