import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";

import {
  expandHome,
  execExecutable,
  findExecutable,
  isMacOS,
  isWindows,
  spawnExecutable,
  terminateProcess,
} from "../agents/platform";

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

export type CodexRateLimitWindow = {
  usedPercent: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
};

export type CodexRateLimitSnapshot = {
  limitId?: string | null;
  limitName?: string | null;
  planType?: string | null;
  primary?: CodexRateLimitWindow | null;
  secondary?: CodexRateLimitWindow | null;
  credits?: { hasCredits: boolean; unlimited: boolean; balance?: string | null } | null;
  individualLimit?: {
    limit: string;
    used: string;
    remainingPercent: number;
    resetsAt: number;
  } | null;
  rateLimitReachedType?: string | null;
};

export type CodexRateLimitsResponse = {
  rateLimits: CodexRateLimitSnapshot;
  rateLimitsByLimitId?: Record<string, CodexRateLimitSnapshot> | null;
  rateLimitResetCredits?: {
    availableCount: number;
    credits?: Array<{
      id: string;
      status: string;
      grantedAt: number;
      expiresAt?: number | null;
      title?: string | null;
      description?: string | null;
    }> | null;
  } | null;
};

export type CodexAccountUsageResponse = {
  summary: {
    lifetimeTokens?: number | null;
    peakDailyTokens?: number | null;
    longestRunningTurnSec?: number | null;
    currentStreakDays?: number | null;
    longestStreakDays?: number | null;
  };
  dailyUsageBuckets?: Array<{ startDate: string; tokens: number }> | null;
};

type CodexPermissionProfileInfo = {
  id: string;
  description: string | null;
  allowed: boolean;
};

export const BUNDLED_CODEX = "/Applications/ChatGPT.app/Contents/Resources/codex";
const WINDOWS_APP_CODEX = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, "OpenAI", "Codex", "bin", "codex.exe")
  : undefined;
const WINDOWS_POWERSHELL = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
const WINDOWS_STANDALONE_CODEX = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, "Programs", "OpenAI", "Codex", "bin", "codex.exe")
  : undefined;
const WINDOWS_NPM_CODEX = process.env.APPDATA
  ? join(process.env.APPDATA, "npm", "codex.cmd")
  : undefined;
const WINDOWS_CODEX_TARGET =
  process.arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
const WINDOWS_CODEX_PACKAGE = process.arch === "arm64" ? "codex-win32-arm64" : "codex-win32-x64";

function windowsNpmNativeCodex(npmBinDirectory: string): string {
  return join(
    npmBinDirectory,
    "node_modules",
    "@openai",
    "codex",
    "node_modules",
    "@openai",
    WINDOWS_CODEX_PACKAGE,
    "vendor",
    WINDOWS_CODEX_TARGET,
    "bin",
    "codex.exe",
  );
}

const WINDOWS_NPM_NATIVE_CODEX = process.env.APPDATA
  ? windowsNpmNativeCodex(join(process.env.APPDATA, "npm"))
  : undefined;

function nativeWindowsCodex(executable: string): string {
  if (!isWindows || !["codex.cmd", "codex.ps1"].includes(basename(executable).toLowerCase())) {
    return executable;
  }
  const nativeExecutable = windowsNpmNativeCodex(dirname(executable));
  return existsSync(nativeExecutable) ? nativeExecutable : executable;
}

const CODEX_CLI_CANDIDATES = isWindows
  ? [
      WINDOWS_STANDALONE_CODEX,
      join(homedir(), ".local", "bin", "codex.exe"),
      WINDOWS_NPM_NATIVE_CODEX,
      WINDOWS_NPM_CODEX,
    ].filter((path): path is string => Boolean(path))
  : ["/opt/homebrew/bin/codex", "/usr/local/bin/codex", "/usr/bin/codex"];

const INTERACTIVE_SOURCES = ["cli", "vscode", "exec", "appServer", "unknown"];
const SUBAGENT_SOURCES = [
  "subAgent",
  "subAgentReview",
  "subAgentCompact",
  "subAgentThreadSpawn",
  "subAgentOther",
];

export async function findCodexExecutable(
  preferred?: string,
  includeBundled = true,
): Promise<string> {
  const bundled = isMacOS
    ? [BUNDLED_CODEX]
    : isWindows && WINDOWS_APP_CODEX
      ? [WINDOWS_APP_CODEX]
      : [];
  // The Windows desktop runtime is app-managed and may terminate immediately
  // when launched from Raycast's extension host. Prefer an installed CLI for
  // the stdio app-server, which reads the same Codex state, and retain the
  // desktop runtime as a fallback for app-only installations.
  const candidates = isWindows
    ? [...CODEX_CLI_CANDIDATES, ...(includeBundled ? bundled : [])]
    : [...(includeBundled ? bundled : []), ...CODEX_CLI_CANDIDATES];
  const executable = await findExecutable({
    preferred,
    candidates,
    commands: ["codex"],
  });
  if (executable) return nativeWindowsCodex(executable);

  throw new Error(
    "Codex executable not found. Install Codex or set its executable path in raygent preferences.",
  );
}

export async function findCodexAppExecutable(preferred?: string): Promise<string> {
  if (isMacOS) {
    const executable = await findExecutable({ candidates: [BUNDLED_CODEX] });
    if (executable) return executable;
    throw new Error("Codex desktop app not found in /Applications.");
  }
  if (isWindows) {
    // Threads started through any Codex app-server share the desktop app's
    // history. Use the extension-host-safe CLI when available.
    return findCodexExecutable(preferred);
  }
  return findCodexExecutable(preferred);
}

export function parseWindowsCodexPackageLocation(output: string): string | undefined {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
}

export async function findCodexDesktopApp(): Promise<string | undefined> {
  if (isMacOS) return existsSync(BUNDLED_CODEX) ? "/Applications/ChatGPT.app" : undefined;
  if (!isWindows) return undefined;

  try {
    const { stdout } = await execExecutable(
      WINDOWS_POWERSHELL,
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1 -ExpandProperty InstallLocation",
      ],
      { timeout: 3_000, maxBuffer: 64 * 1024 },
    );
    const packageLocation = parseWindowsCodexPackageLocation(stdout);
    if (packageLocation) return packageLocation;
  } catch {
    // Fall back to the legacy app-managed runtime location below.
  }

  return WINDOWS_APP_CODEX && existsSync(WINDOWS_APP_CODEX)
    ? dirname(dirname(WINDOWS_APP_CODEX))
    : undefined;
}

export class AppServerClient extends EventEmitter {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly executable: string;
  private readonly pending = new Map<JsonRpcId, PendingRequest>();
  private stdoutBuffer = "";
  private stdoutTail = "";
  private stderrTail = "";
  private requestCounter = 0;
  private initialized = false;
  private disposed = false;

  private constructor(child: ChildProcessWithoutNullStreams, executable: string) {
    super();
    this.child = child;
    this.executable = executable;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4_000);
    });
    child.on("error", (error) => this.failAll(error));
    child.on("exit", (code, signal) => {
      if (!this.disposed) {
        const detail = this.stderrTail.trim() || this.stdoutTail.trim();
        console.error(
          `[raygent] Codex app-server exited unexpectedly: executable=${this.executable} code=${String(code)} signal=${String(signal)}${detail ? ` detail=${detail}` : ""}`,
        );
        this.failAll(
          new Error(
            `Codex app-server (${this.executable}) exited (${signal ?? code ?? "unknown"})${detail ? `: ${detail}` : ""}`,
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
    // Raycast's Windows extension host runs from C:\Windows\System32. Use the
    // user's home as a neutral app-server directory; each thread still receives
    // its requested cwd explicitly.
    const cwd = isWindows ? homedir() : undefined;
    const launchExecutable = nativeWindowsCodex(resolvedExecutable);
    const launchArgs = ["app-server", "--listen", "stdio://"];
    console.info(
      `[raygent] Starting Codex app-server: ${launchExecutable} ${launchArgs.join(" ")}${cwd ? `; cwd=${cwd}` : ""}`,
    );
    const child = spawnExecutable(launchExecutable, launchArgs, {
      cwd,
      env: process.env,
    });
    const client = new AppServerClient(child, resolvedExecutable);
    await client.request("initialize", {
      clientInfo: { name: "raygent", title: "raygent", version: "0.1.0" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    client.initialized = true;
    client.stdoutTail = "";
    client.notify("initialized");
    console.info("[raygent] Codex app-server initialized");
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

  async readAccountRateLimits(): Promise<CodexRateLimitsResponse> {
    return this.request<CodexRateLimitsResponse>("account/rateLimits/read");
  }

  async readAccountUsage(): Promise<CodexAccountUsageResponse> {
    return this.request<CodexAccountUsageResponse>("account/usage/read");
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
    terminateProcess(this.child);
    this.removeAllListeners();
  }

  private write(message: AppServerMessage): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onStdout(chunk: string): void {
    if (!this.initialized) this.stdoutTail = `${this.stdoutTail}${chunk}`.slice(-4_000);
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
