import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { EventEmitter } from "node:events";

import type {
  AppServerMessage,
  CodexThread,
  JsonRpcId,
  Preferences,
  ThreadListResponse,
  ThreadReadResponse,
  UserInput,
} from "./types";

type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

export type CodexModelInfo = {
  model: string;
  displayName: string;
  description: string;
  supportedReasoningEfforts: Array<{ reasoningEffort: string; description: string }>;
  defaultReasoningEffort: string;
  isDefault: boolean;
};

type CodexPermissionProfileInfo = {
  id: string;
  description: string | null;
  allowed: boolean;
};

export const BUNDLED_CODEX = "/Applications/ChatGPT.app/Contents/Resources/codex";
const CODEX_CANDIDATES = [
  BUNDLED_CODEX,
  "/opt/homebrew/bin/codex",
  "/usr/local/bin/codex",
  "/usr/bin/codex",
];

const INTERACTIVE_SOURCES = ["cli", "vscode", "exec", "appServer", "unknown"];
const SUBAGENT_SOURCES = [
  "subAgent",
  "subAgentReview",
  "subAgentCompact",
  "subAgentThreadSpawn",
  "subAgentOther",
];

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  return path;
}

export async function findCodexExecutable(
  preferred?: string,
  includeBundled = true,
): Promise<string> {
  const candidates = [
    preferred?.trim(),
    ...(includeBundled
      ? CODEX_CANDIDATES
      : CODEX_CANDIDATES.filter((path) => path !== BUNDLED_CODEX)),
  ]
    .filter((candidate): candidate is string => Boolean(candidate))
    .map(expandHome);

  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try next well-known location.
    }
  }

  throw new Error(
    "Codex executable not found. Install the Codex desktop app or set its path in raygent preferences.",
  );
}

export class AppServerClient extends EventEmitter {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<JsonRpcId, PendingRequest>();
  private stdoutBuffer = "";
  private stderrTail = "";
  private requestCounter = 0;
  private disposed = false;

  private constructor(child: ChildProcessWithoutNullStreams) {
    super();
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4_000);
    });
    child.on("error", (error) => this.failAll(error));
    child.on("exit", (code, signal) => {
      if (!this.disposed) {
        const detail = this.stderrTail.trim();
        this.failAll(
          new Error(
            `Codex app-server exited (${signal ?? code ?? "unknown"})${detail ? `: ${detail}` : ""}`,
          ),
        );
      }
      this.emit("exit");
    });
  }

  static async connect(
    preferences: Pick<Preferences, "codexExecutable">,
  ): Promise<AppServerClient> {
    const executable = await findCodexExecutable(preferences.codexExecutable);
    return AppServerClient.connectExecutable(executable);
  }

  static async connectExecutable(executable: string): Promise<AppServerClient> {
    const resolvedExecutable = expandHome(executable);
    await access(resolvedExecutable, constants.X_OK);
    const child = spawn(resolvedExecutable, ["app-server", "--stdio"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    const client = new AppServerClient(child);
    await client.request("initialize", {
      clientInfo: { name: "raygent", title: "raygent", version: "0.1.0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    client.notify("initialized");
    return client;
  }

  request<T>(method: string, params?: unknown, timeoutMs = 15_000): Promise<T> {
    if (this.disposed) return Promise.reject(new Error("Codex app-server is closed"));
    const id = `${++this.requestCounter}:${randomUUID()}`;
    const message: AppServerMessage = { id, method, params };

    return new Promise<T>((resolvePromise, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => resolvePromise(value as T),
        reject,
        timeout,
      });
      this.write(message);
    });
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  respond(id: JsonRpcId, result: unknown): void {
    this.write({ id, result });
  }

  async listThreads(
    limit: number,
    includeSubagents: boolean,
    sourceKinds?: string[],
    includeArchived = true,
  ): Promise<CodexThread[]> {
    const sources =
      sourceKinds ??
      (includeSubagents ? [...INTERACTIVE_SOURCES, ...SUBAGENT_SOURCES] : INTERACTIVE_SOURCES);
    const list = async (archived: boolean) => {
      const response = await this.request<ThreadListResponse>("thread/list", {
        limit,
        sortKey: "updated_at",
        sortDirection: "desc",
        archived,
        sourceKinds: sources,
        useStateDbOnly: true,
      });
      return response.data.map((thread) => ({ ...thread, archived }));
    };
    const [current, archived] = await Promise.all([
      list(false),
      includeArchived ? list(true) : Promise.resolve([]),
    ]);
    return [...current, ...archived]
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, limit);
  }

  async readThread(threadId: string): Promise<CodexThread> {
    const response = await this.request<ThreadReadResponse>("thread/read", {
      threadId,
      includeTurns: true,
    });
    return response.thread;
  }

  async sendMessage(threadId: string, text: string): Promise<void> {
    await this.request("thread/resume", { threadId, excludeTurns: true }, 30_000);
    const input: UserInput[] = [{ type: "text", text, text_elements: [] }];
    await this.startTurn(threadId, input);
  }

  async sendInput(threadId: string, input: UserInput[]): Promise<void> {
    await this.request("thread/resume", { threadId, excludeTurns: true }, 30_000);
    await this.startTurn(threadId, input);
  }

  async startThread(params: {
    cwd: string;
    input: UserInput[];
    model?: string;
    effort?: string;
    permissions?: string;
    name?: string;
    source?: "appServer" | "cli";
  }): Promise<CodexThread> {
    const response = await this.request<{ thread: CodexThread }>(
      "thread/start",
      {
        cwd: params.cwd,
        model: params.model?.trim() || undefined,
        permissions: params.permissions?.trim() || undefined,
        threadSource: params.source ?? "appServer",
      },
      30_000,
    );
    await this.startTurn(response.thread.id, params.input, params.effort);
    if (params.name?.trim()) {
      try {
        await this.setThreadName(response.thread.id, params.name.trim());
        response.thread.name = params.name.trim();
      } catch {
        // The running task matters more than its optional display name.
      }
    }
    return response.thread;
  }

  async setThreadName(threadId: string, name: string): Promise<void> {
    await this.request("thread/name/set", { threadId, name });
  }

  async listModels(): Promise<CodexModelInfo[]> {
    const models: CodexModelInfo[] = [];
    let cursor: string | null = null;
    do {
      const response: {
        data: CodexModelInfo[];
        nextCursor: string | null;
      } = await this.request("model/list", { cursor, limit: 100, includeHidden: false });
      models.push(...response.data);
      cursor = response.nextCursor;
    } while (cursor);
    return models;
  }

  async listPermissionProfiles(cwd?: string): Promise<CodexPermissionProfileInfo[]> {
    const profiles: CodexPermissionProfileInfo[] = [];
    let cursor: string | null = null;
    do {
      const response: {
        data: CodexPermissionProfileInfo[];
        nextCursor: string | null;
      } = await this.request("permissionProfile/list", {
        cursor,
        limit: 100,
        cwd: cwd || undefined,
      });
      profiles.push(...response.data);
      cursor = response.nextCursor;
    } while (cursor);
    return profiles;
  }

  private async startTurn(threadId: string, input: UserInput[], effort?: string): Promise<void> {
    await this.request(
      "turn/start",
      { threadId, input, effort: effort?.trim() || undefined, clientUserMessageId: randomUUID() },
      30_000,
    );
  }

  async interrupt(threadId: string, turnId: string): Promise<void> {
    await this.request("turn/interrupt", { threadId, turnId });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failAll(new Error("Codex app-server closed"));
    this.child.kill("SIGTERM");
    this.removeAllListeners();
  }

  private write(message: AppServerMessage): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk;
    let newline = this.stdoutBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1);
      if (line) {
        try {
          this.route(JSON.parse(line) as AppServerMessage);
        } catch (error) {
          this.emit("protocolError", error);
        }
      }
      newline = this.stdoutBuffer.indexOf("\n");
    }
  }

  private route(message: AppServerMessage): void {
    if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timeout);
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(
          new Error(message.error.message ?? `Codex error ${message.error.code ?? ""}`),
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.id !== undefined && message.method) {
      if (message.method === "currentTime/read") {
        this.respond(message.id, { currentTimeAt: Math.floor(Date.now() / 1_000) });
        return;
      }
      this.emit("serverRequest", message);
      return;
    }

    if (message.method) this.emit("notification", message);
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

let sharedClient: Promise<AppServerClient> | null = null;

export function getAppServer(
  preferences: Pick<Preferences, "codexExecutable">,
): Promise<AppServerClient> {
  if (!sharedClient) {
    sharedClient = AppServerClient.connect(preferences).then((client) => {
      client.once("exit", () => {
        sharedClient = null;
      });
      return client;
    });
  }
  return sharedClient;
}

export function isDesktopCodexInstalled(): boolean {
  return existsSync(BUNDLED_CODEX);
}
