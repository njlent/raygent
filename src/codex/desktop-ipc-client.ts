import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import net from "node:net";

import type {
  DesktopConversationState,
  DesktopPatch,
  JsonRpcId,
  LiveThread,
  ThreadStatus,
  UserInput,
} from "./types";

type IpcMessage = {
  type: "request" | "response" | "broadcast" | "client-discovery-request" | string;
  requestId?: string;
  sourceClientId?: string;
  targetClientIds?: string[];
  resultType?: "success" | "error";
  method?: string;
  version?: number;
  error?: string;
  result?: Record<string, unknown>;
  params?: Record<string, unknown>;
  request?: IpcMessage;
  response?: { canHandle: boolean };
  targetClientId?: string;
};

type PendingRequest = {
  resolve: (message: IpcMessage) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
};

type LightweightThread = {
  ownerClientId: string;
  revision: number;
  state: DesktopConversationState;
};

const MAX_FRAME_SIZE = 256 * 1024 * 1024;
export const LOCAL_CODEX_HOST_ID = "local";
export const DESKTOP_SOCKET_PATH =
  process.platform === "win32"
    ? "\\\\.\\pipe\\codex-ipc"
    : join(homedir(), ".codex", "ipc", "ipc.sock");

const METHOD_VERSIONS: Record<string, number> = {
  "thread-stream-state-changed": 11,
  "thread-stream-following-changed": 1,
  "thread-follower-start-turn": 1,
  "thread-follower-steer-turn": 1,
  "thread-follower-interrupt-turn": 2,
  "thread-follower-command-approval-decision": 1,
  "thread-follower-file-approval-decision": 1,
  "thread-follower-permissions-request-approval-response": 1,
  "thread-follower-submit-user-input": 1,
};

function encodeFrame(message: IpcMessage): Buffer {
  const payload = Buffer.from(JSON.stringify(message), "utf8");
  const frame = Buffer.allocUnsafe(payload.length + 4);
  frame.writeUInt32LE(payload.length, 0);
  payload.copy(frame, 4);
  return frame;
}

export function applyDesktopPatches(
  state: DesktopConversationState,
  patches: DesktopPatch[],
): DesktopConversationState {
  for (const patch of patches) {
    if (patch.path.length === 0) continue;
    let parent: unknown = state;
    const parentPath = patch.path.slice(0, -1);
    for (const [index, segment] of parentPath.entries()) {
      if (typeof parent !== "object" || parent === null) break;
      const record = parent as Record<string | number, unknown>;
      if (record[segment] === undefined) {
        record[segment] = typeof patch.path[index + 1] === "number" ? [] : {};
      }
      parent = record[segment];
    }
    if (typeof parent !== "object" || parent === null) continue;
    const key = patch.path.at(-1) as string | number;
    if (Array.isArray(parent) && typeof key === "number") {
      if (patch.op === "remove") parent.splice(key, 1);
      else if (patch.op === "add") parent.splice(key, 0, patch.value);
      else parent[key] = patch.value;
    } else {
      const record = parent as Record<string | number, unknown>;
      if (patch.op === "remove") delete record[key];
      else record[key] = patch.value;
    }
  }
  return state;
}

export function isDesktopThreadFollowed(
  followedThreads: ReadonlyMap<string, number>,
  key: string,
): boolean {
  return (followedThreads.get(key) ?? 0) > 0;
}

export function desktopThreadKey(threadId: string, hostId = LOCAL_CODEX_HOST_ID): string {
  return `${hostId}\0${threadId}`;
}

export function shouldRetainDesktopFollow(status?: ThreadStatus): boolean {
  return status?.type === "active";
}

export function effectiveDesktopListStatus(
  threadStatus: ThreadStatus,
  liveStatus?: ThreadStatus,
  lastKnownDesktopStatus?: ThreadStatus,
): ThreadStatus {
  if (liveStatus) return liveStatus;
  if (threadStatus.type !== "notLoaded") return threadStatus;
  return lastKnownDesktopStatus ?? threadStatus;
}

export function effectiveDesktopDetailStatus(
  threadStatus: ThreadStatus,
  liveStatus?: ThreadStatus,
  launchedStatus?: ThreadStatus,
): ThreadStatus {
  if (liveStatus) return liveStatus;
  if (launchedStatus?.type === "active") return launchedStatus;
  return threadStatus;
}

export class DesktopIpcClient extends EventEmitter {
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private clientId = "initializing-client";
  private readonly pending = new Map<string, PendingRequest>();
  private readonly liveThreads = new Map<string, LiveThread>();
  private readonly followedThreads = new Map<string, number>();
  private readonly statusThreads = new Map<string, LightweightThread>();
  private readonly statusFollowedThreads = new Map<string, number>();
  private disposed = false;

  static async connect(): Promise<DesktopIpcClient> {
    if (process.platform !== "darwin" && process.platform !== "win32") {
      throw new Error("Codex desktop follower IPC requires macOS or Windows");
    }
    if (process.platform === "darwin") {
      const file = statSync(DESKTOP_SOCKET_PATH);
      if (!file.isSocket() || (process.getuid && file.uid !== process.getuid())) {
        throw new Error("Codex desktop IPC socket failed its ownership check");
      }
    }
    const client = new DesktopIpcClient();
    await client.open();
    return client;
  }

  getLiveThread(threadId: string, hostId = LOCAL_CODEX_HOST_ID): LiveThread | undefined {
    return this.liveThreads.get(desktopThreadKey(threadId, hostId));
  }

  getStatus(threadId: string, hostId = LOCAL_CODEX_HOST_ID): ThreadStatus | undefined {
    const key = desktopThreadKey(threadId, hostId);
    return (
      this.liveThreads.get(key)?.state.threadRuntimeStatus ??
      this.statusThreads.get(key)?.state.threadRuntimeStatus
    );
  }

  follow(threadId: string, hostId = LOCAL_CODEX_HOST_ID): () => void {
    const key = desktopThreadKey(threadId, hostId);
    const count = this.followedThreads.get(key) ?? 0;
    this.followedThreads.set(key, count + 1);
    if (count === 0) this.setFollowing(threadId, hostId, true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.followedThreads.get(key) ?? 1) - 1;
      if (next > 0) this.followedThreads.set(key, next);
      else {
        this.followedThreads.delete(key);
        this.liveThreads.delete(key);
        this.emit("liveThreadRemoved", threadId, hostId);
        if (!isDesktopThreadFollowed(this.statusFollowedThreads, key))
          this.setFollowing(threadId, hostId, false);
      }
    };
  }

  followStatus(threadId: string, hostId = LOCAL_CODEX_HOST_ID): () => void {
    const key = desktopThreadKey(threadId, hostId);
    const count = this.statusFollowedThreads.get(key) ?? 0;
    this.statusFollowedThreads.set(key, count + 1);
    if (count === 0) this.setFollowing(threadId, hostId, true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (this.statusFollowedThreads.get(key) ?? 1) - 1;
      if (next > 0) this.statusFollowedThreads.set(key, next);
      else {
        this.statusFollowedThreads.delete(key);
        this.statusThreads.delete(key);
        this.emit("threadStatusRemoved", threadId, hostId);
        if (!isDesktopThreadFollowed(this.followedThreads, key))
          this.setFollowing(threadId, hostId, false);
      }
    };
  }

  async sendMessage(
    threadId: string,
    input: UserInput[],
    hostId = LOCAL_CODEX_HOST_ID,
  ): Promise<void> {
    const live = this.liveThreads.get(desktopThreadKey(threadId, hostId));
    if (!live) throw new Error("This thread is not owned by the running Codex app");
    const active = live.state.threadRuntimeStatus?.type === "active";
    if (active) {
      await this.followerRequest(
        "thread-follower-steer-turn",
        {
          conversationId: threadId,
          input,
          restoreMessage: false,
          serviceTier: null,
          attachments: [],
          clientUserMessageId: randomUUID(),
        },
        live.ownerClientId,
      );
    } else {
      await this.followerRequest(
        "thread-follower-start-turn",
        {
          conversationId: threadId,
          turnStartParams: { input, clientUserMessageId: randomUUID() },
        },
        live.ownerClientId,
      );
    }
  }

  async interrupt(threadId: string, hostId = LOCAL_CODEX_HOST_ID): Promise<void> {
    const live = this.requireLiveThread(threadId, hostId);
    await this.followerRequest(
      "thread-follower-interrupt-turn",
      { conversationId: threadId },
      live.ownerClientId,
    );
  }

  async answerApproval(
    threadId: string,
    requestId: JsonRpcId,
    kind: "command" | "file",
    decision: "accept" | "acceptForSession" | "decline" | "cancel",
    hostId = LOCAL_CODEX_HOST_ID,
  ): Promise<void> {
    const live = this.requireLiveThread(threadId, hostId);
    await this.followerRequest(
      kind === "command"
        ? "thread-follower-command-approval-decision"
        : "thread-follower-file-approval-decision",
      { conversationId: threadId, requestId, decision },
      live.ownerClientId,
    );
  }

  async answerUserInput(
    threadId: string,
    requestId: JsonRpcId,
    answers: Record<string, { answers: string[] }>,
    hostId = LOCAL_CODEX_HOST_ID,
  ): Promise<void> {
    const live = this.requireLiveThread(threadId, hostId);
    await this.followerRequest(
      "thread-follower-submit-user-input",
      { conversationId: threadId, requestId, response: { answers } },
      live.ownerClientId,
    );
  }

  async answerPermissions(
    threadId: string,
    requestId: JsonRpcId,
    response: {
      permissions: Record<string, unknown>;
      scope: "turn" | "session";
    },
    hostId = LOCAL_CODEX_HOST_ID,
  ): Promise<void> {
    const live = this.requireLiveThread(threadId, hostId);
    await this.followerRequest(
      "thread-follower-permissions-request-approval-response",
      { conversationId: threadId, requestId, response },
      live.ownerClientId,
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const followed = new Set([
      ...this.followedThreads.keys(),
      ...this.statusFollowedThreads.keys(),
    ]);
    for (const key of followed) {
      const separator = key.indexOf("\0");
      this.setFollowing(key.slice(separator + 1), key.slice(0, separator), false);
    }
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error("Codex desktop IPC closed"));
    }
    this.pending.clear();
    this.socket?.end();
    this.socket = null;
    this.removeAllListeners();
  }

  private async open(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const socket = net.createConnection(DESKTOP_SOCKET_PATH);
      this.socket = socket;
      socket.on("data", (chunk) => this.onData(chunk));
      socket.once("error", reject);
      socket.once("connect", resolve);
    });
    const response = await this.request("initialize", { clientType: "raygent" }, undefined, 0);
    const id = response.result?.clientId;
    if (typeof id !== "string") throw new Error("Codex desktop IPC initialization failed");
    this.clientId = id;
  }

  private requireLiveThread(threadId: string, hostId: string): LiveThread {
    const live = this.liveThreads.get(desktopThreadKey(threadId, hostId));
    if (!live) throw new Error("No live Codex desktop owner for this thread");
    return live;
  }

  private followerRequest(
    method: string,
    params: Record<string, unknown>,
    ownerClientId: string,
  ): Promise<IpcMessage> {
    return this.request(method, params, ownerClientId, METHOD_VERSIONS[method] ?? 0, 30_000);
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    targetClientId?: string,
    version = METHOD_VERSIONS[method] ?? 0,
    timeoutMs = 8_000,
  ): Promise<IpcMessage> {
    const requestId = randomUUID();
    const message: IpcMessage = {
      type: "request",
      requestId,
      sourceClientId: this.clientId,
      version,
      method,
      params,
    };
    if (targetClientId) message.targetClientId = targetClientId;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Codex desktop request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timeout });
      this.write(message);
    });
  }

  private broadcast(method: string, params: Record<string, unknown>): void {
    if (!this.socket?.writable || this.clientId === "initializing-client") return;
    this.write({
      type: "broadcast",
      method,
      sourceClientId: this.clientId,
      version: METHOD_VERSIONS[method] ?? 0,
      params,
    });
  }

  private setFollowing(threadId: string, hostId: string, following: boolean): void {
    this.broadcast("thread-stream-following-changed", {
      conversationId: threadId,
      hostId,
      following,
    });
  }

  private write(message: IpcMessage): void {
    this.socket?.write(encodeFrame(message));
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 4) {
      const size = this.buffer.readUInt32LE(0);
      if (size === 0 || size > MAX_FRAME_SIZE) {
        this.socket?.destroy(new Error(`Invalid Codex IPC frame length: ${size}`));
        return;
      }
      if (this.buffer.length < size + 4) return;
      const payload = this.buffer.subarray(4, size + 4).toString("utf8");
      this.buffer = this.buffer.subarray(size + 4);
      if (this.buffer.length === 0) this.buffer = Buffer.alloc(0);
      try {
        this.route(JSON.parse(payload) as IpcMessage);
      } catch (error) {
        this.emit("protocolError", error);
      }
    }
  }

  private route(message: IpcMessage): void {
    if (message.type === "response" && message.requestId) {
      const pending = this.pending.get(message.requestId);
      if (!pending) return;
      clearTimeout(pending.timeout);
      this.pending.delete(message.requestId);
      if (message.resultType === "error")
        pending.reject(new Error(message.error ?? "Codex IPC error"));
      else pending.resolve(message);
      return;
    }

    if (message.type === "client-discovery-request" && message.requestId) {
      this.write({
        type: "client-discovery-response",
        requestId: message.requestId,
        response: { canHandle: false },
      });
      return;
    }

    if (message.type !== "broadcast" || message.method !== "thread-stream-state-changed") return;
    const params = message.params;
    const threadId = params?.conversationId;
    const hostId = typeof params?.hostId === "string" ? params.hostId : LOCAL_CODEX_HOST_ID;
    const key = desktopThreadKey(threadId as string, hostId);
    const change = params?.change as
      | { type: "snapshot"; revision: number; conversationState: DesktopConversationState }
      | { type: "patches"; baseRevision: number; revision: number; patches: DesktopPatch[] }
      | undefined;
    if (typeof threadId !== "string" || !change || !message.sourceClientId) return;
    const followsThread = isDesktopThreadFollowed(this.followedThreads, key);
    const followsStatus = isDesktopThreadFollowed(this.statusFollowedThreads, key);
    if (!followsThread && !followsStatus) return;

    if (change.type === "snapshot") {
      if (followsThread) {
        const live: LiveThread = {
          hostId,
          threadId,
          ownerClientId: message.sourceClientId,
          revision: change.revision,
          state: change.conversationState,
        };
        this.liveThreads.set(key, live);
        this.emit("liveThread", live);
      }
      if (followsStatus) {
        const statusThread: LightweightThread = {
          ownerClientId: message.sourceClientId,
          revision: change.revision,
          state: {
            id: change.conversationState.id,
            threadRuntimeStatus: change.conversationState.threadRuntimeStatus,
          },
        };
        this.statusThreads.set(key, statusThread);
        if (statusThread.state.threadRuntimeStatus)
          this.emit("threadStatus", threadId, statusThread.state.threadRuntimeStatus, hostId);
      }
      return;
    }

    if (followsThread) {
      const live = this.liveThreads.get(key);
      if (
        live &&
        live.ownerClientId === message.sourceClientId &&
        live.revision === change.baseRevision
      ) {
        applyDesktopPatches(live.state, change.patches);
        live.revision = change.revision;
        this.emit("liveThread", { ...live });
      }
    }
    if (followsStatus) {
      const statusThread = this.statusThreads.get(key);
      if (
        statusThread &&
        statusThread.ownerClientId === message.sourceClientId &&
        statusThread.revision === change.baseRevision
      ) {
        const statusPatches = change.patches.filter(
          (patch) => patch.path[0] === "threadRuntimeStatus",
        );
        applyDesktopPatches(statusThread.state, statusPatches);
        statusThread.revision = change.revision;
        if (statusPatches.length && statusThread.state.threadRuntimeStatus)
          this.emit("threadStatus", threadId, statusThread.state.threadRuntimeStatus, hostId);
      }
    }
  }
}

let sharedDesktopClient: Promise<DesktopIpcClient | null> | null = null;

export function getDesktopIpc(): Promise<DesktopIpcClient | null> {
  if (process.platform !== "darwin" && process.platform !== "win32") {
    return Promise.resolve(null);
  }
  if (!sharedDesktopClient) {
    sharedDesktopClient = DesktopIpcClient.connect().catch(() => {
      sharedDesktopClient = null;
      return null;
    });
  }
  return sharedDesktopClient;
}
