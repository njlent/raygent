import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { watch, type Dirent, type FSWatcher } from "node:fs";
import { open as openFile, readFile, readdir, stat } from "node:fs/promises";

import type { ClaudeFileChange, ClaudeHistoryRecord, ClaudeMessage, ClaudeThread } from "./types";
import type { ThreadStatus } from "../codex/types";
import { execExecutable, expandHome, isWindows } from "../agents/platform";

const CLAUDE_ROOT = process.env.CLAUDE_CONFIG_DIR
  ? resolve(expandHome(process.env.CLAUDE_CONFIG_DIR))
  : join(homedir(), ".claude");
const CLAUDE_PROJECTS = join(CLAUDE_ROOT, "projects");
const CLAUDE_SESSIONS = join(CLAUDE_ROOT, "sessions");
const MAX_HISTORY_BYTES = 8 * 1_024 * 1_024;
const MAX_INITIAL_HISTORY_BYTES = 512 * 1_024;
const MAX_HISTORY_RECORDS = 5_000;
const MAX_MESSAGES = 200;
const MAX_MESSAGE_CHARS = 20_000;
const MAX_ACTIVITIES = 1_000;
const MAX_ACTIVITY_DETAIL_CHARS = 20_000;
const MAX_ACTIVITY_REPORT_ITEMS = 200;
const MAX_ACTIVITY_REPORT_BODY_CHARS = 400_000;
const MAX_ACTIVITY_REPORT_FILES = 100;
const MAX_FILE_CHANGES = 1_000;

type CacheEntry = { mtimeMs: number; size: number; thread: ClaudeThread };
const cache = new Map<string, CacheEntry>();
const raygentRunning = new Set<string>();
const historySubscribers = new Set<() => void>();
let indexedFiles: Set<string> | undefined;
let historyWatcher: FSWatcher | undefined;
let notifyTimer: NodeJS.Timeout | undefined;

function timestamp(value?: string): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time / 1_000 : null;
}

function contentText(content: string | Array<Record<string, unknown>> | undefined): string {
  if (typeof content === "string") return content.trim().slice(0, MAX_MESSAGE_CHARS);
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) => {
      if (!block || typeof block !== "object" || block.type !== "text") return [];
      return typeof block.text === "string" ? [block.text] : [];
    })
    .join("\n\n")
    .trim()
    .slice(0, MAX_MESSAGE_CHARS);
}

function activityDetail(value: string): string {
  return value.length <= MAX_ACTIVITY_DETAIL_CHARS
    ? value
    : `${value.slice(0, MAX_ACTIVITY_DETAIL_CHARS)}\n… [truncated]`;
}

function splitLines(value: unknown): string[] {
  if (typeof value !== "string" || !value) return [];
  const result = value.split("\n");
  if (result.at(-1) === "") result.pop();
  return result;
}

function changedLineCounts(oldValue: unknown, newValue: unknown) {
  const oldLines = splitLines(oldValue);
  const newLines = splitLines(newValue);
  let start = 0;
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const removed = oldLines.slice(start, oldEnd);
  const added = newLines.slice(start, newEnd);
  if (removed.length * added.length > 100_000) {
    return { additions: 0, deletions: 0, lineCountsKnown: false };
  }

  const longest = new Array<number>(added.length + 1).fill(0);
  for (const oldLine of removed) {
    let diagonal = 0;
    for (let index = 1; index <= added.length; index += 1) {
      const above = longest[index];
      longest[index] =
        oldLine === added[index - 1] ? diagonal + 1 : Math.max(longest[index], longest[index - 1]);
      diagonal = above;
    }
  }
  const unchanged = longest[added.length];
  return {
    additions: added.length - unchanged,
    deletions: removed.length - unchanged,
    lineCountsKnown: true,
  };
}

function fileChange(turnId: string, name: string, input: unknown): ClaudeFileChange | null {
  if (!input || typeof input !== "object") return null;
  const values = input as Record<string, unknown>;
  const path = values.file_path;
  if (typeof path !== "string") return null;
  if (name === "Write") {
    return { turnId, path, additions: 0, deletions: 0, lineCountsKnown: false };
  }
  if (name === "Edit") {
    const oldValue = values.old_string;
    const newValue = values.new_string;
    const lineAligned =
      typeof oldValue === "string" &&
      typeof newValue === "string" &&
      oldValue.endsWith("\n") &&
      newValue.endsWith("\n");
    if (values.replace_all === true || !lineAligned) {
      return { turnId, path, additions: 0, deletions: 0, lineCountsKnown: false };
    }
    const counts = changedLineCounts(oldValue, newValue);
    return {
      turnId,
      path,
      ...counts,
    };
  }
  return null;
}

function imageOnlyUserText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.some(
    (block) =>
      block && typeof block === "object" && (block.type === "image" || block.type === "image_url"),
  )
    ? "[Image attachment]"
    : "";
}

function currentBranch(records: ClaudeHistoryRecord[]): ClaudeHistoryRecord[] {
  const linked = records.filter(
    (record) =>
      !record.isSidechain &&
      record.uuid &&
      Object.prototype.hasOwnProperty.call(record, "parentUuid"),
  );
  if (!linked.length) return records;

  const byId = new Map(
    records.flatMap((record) =>
      record.uuid && !record.isSidechain ? [[record.uuid, record] as const] : [],
    ),
  );
  const leaf = [...linked]
    .reverse()
    .find(
      (record) =>
        record.type === "user" ||
        record.type === "assistant" ||
        (record.type === "attachment" && record.attachment?.commandMode === "prompt"),
    );
  if (!leaf?.uuid) return records;

  const branch = new Set<string>();
  let cursor: ClaudeHistoryRecord | undefined = leaf;
  while (cursor?.uuid && !branch.has(cursor.uuid)) {
    branch.add(cursor.uuid);
    cursor = cursor.parentUuid ? byId.get(cursor.parentUuid) : undefined;
  }
  return records.filter(
    (record) =>
      !record.isSidechain &&
      (record.uuid ? branch.has(record.uuid) : Boolean(record.aiTitle || record.customTitle)),
  );
}

export type LiveClaudeSession = { pid: number; status?: string };

export function liveClaudeThreadStatus(
  live: LiveClaudeSession | Pick<LiveClaudeSession, "status"> | boolean | undefined,
): ThreadStatus {
  if (!live) return { type: "idle" };
  const status = typeof live === "object" ? live.status : undefined;
  if (status === "idle") return { type: "idle" };
  if (status === "waiting") return { type: "active", activeFlags: ["waitingOnUserInput"] };
  return { type: "active", activeFlags: [] };
}

export function parseClaudeHistory(
  records: ClaudeHistoryRecord[],
  filePath: string,
  modifiedAt: number,
  live: Pick<LiveClaudeSession, "status"> | boolean = false,
  initialCwd?: string,
): ClaudeThread {
  records = currentBranch(records);
  const id = records.find((record) => record.sessionId)?.sessionId ?? basename(filePath, ".jsonl");
  const messages: ClaudeMessage[] = [];
  const activities: ClaudeThread["activities"] = [];
  const fileChanges: ClaudeFileChange[] = [];
  const pendingFileChanges = new Map<string, ClaudeFileChange>();
  let currentTurnId = `${id}:initial`;
  let cwd = "";
  let resumeCwd = initialCwd ?? "";
  let title = "";
  let customTitle = "";
  let preview = "";
  let model: string | undefined;
  let createdAt = modifiedAt;
  let updatedAt = modifiedAt;

  for (const [index, record] of records.entries()) {
    const time = timestamp(record.timestamp);
    if (time !== null) {
      createdAt = Math.min(createdAt, time);
      updatedAt = Math.max(updatedAt, time);
    }
    if (record.cwd) {
      if (!resumeCwd) resumeCwd = record.cwd;
      cwd = record.cwd;
    }
    if (record.aiTitle) title = record.aiTitle.trim();
    if (record.customTitle) customTitle = record.customTitle.trim();
    if (record.message?.model) model = record.message.model;

    const text = contentText(record.message?.content);
    const queuedPrompt =
      record.type === "attachment" &&
      record.attachment?.type === "queued_command" &&
      record.attachment.commandMode === "prompt"
        ? contentText(record.attachment.prompt)
        : "";
    const userText = queuedPrompt || text || imageOnlyUserText(record.message?.content);
    const actualUser =
      queuedPrompt.length > 0 ||
      (record.type === "user" &&
        !record.toolUseResult &&
        !record.isCompactSummary &&
        !record.isMeta &&
        !record.sourceToolUseID &&
        record.promptSource !== "system" &&
        (!record.origin?.kind || record.origin.kind === "human") &&
        Boolean(userText));
    if (actualUser) {
      currentTurnId = record.uuid ?? `${id}:turn:${index}`;
      if (!preview) preview = userText;
      messages.push({
        id: record.uuid ?? `${id}:user:${index}`,
        turnId: currentTurnId,
        role: "user",
        label: "You",
        text: userText,
        timestamp: time,
      });
      continue;
    }

    if (record.type !== "assistant" || !Array.isArray(record.message?.content)) {
      if (Array.isArray(record.message?.content)) {
        for (const block of record.message.content) {
          if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
          const change = pendingFileChanges.get(block.tool_use_id);
          if (change && block.is_error !== true) fileChanges.push(change);
          pendingFileChanges.delete(block.tool_use_id);
        }
      }
      continue;
    }
    if (text) {
      messages.push({
        id: record.uuid ?? `${id}:assistant:${index}`,
        turnId: currentTurnId,
        role: "assistant",
        label: "Claude",
        text,
        timestamp: time,
      });
    }
    for (const block of record.message.content) {
      if (block.type === "thinking") {
        activities.push({
          turnId: currentTurnId,
          label: "Reasoning",
          kind: "reasoning",
          detail: typeof block.thinking === "string" ? activityDetail(block.thinking) : undefined,
        });
        continue;
      }
      if (block.type !== "tool_use") continue;
      const name = typeof block.name === "string" ? block.name : "Tool call";
      activities.push({
        turnId: currentTurnId,
        label: name,
        kind: "tool",
        detail: block.input ? activityDetail(JSON.stringify(block.input, null, 2)) : undefined,
      });
      const change = fileChange(currentTurnId, name, block.input);
      if (change && typeof block.id === "string") pendingFileChanges.set(block.id, change);
    }
  }

  const fallbackTitle = preview.split("\n")[0].trim() || "Untitled Claude session";
  return {
    id,
    filePath,
    title: customTitle || title || fallbackTitle,
    preview,
    cwd: cwd || homedir(),
    resumeCwd: resumeCwd || cwd || homedir(),
    createdAt,
    updatedAt,
    status: raygentRunning.has(id)
      ? { type: "active", activeFlags: [] }
      : liveClaudeThreadStatus(live),
    openElsewhere: Boolean(live) && !raygentRunning.has(id),
    model,
    messages: messages.reverse().slice(0, MAX_MESSAGES),
    activities: activities.slice(-MAX_ACTIVITIES),
    fileChanges: fileChanges.slice(-MAX_FILE_CHANGES),
  };
}

async function walk(directory: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "subagents") return [];
        return walk(path);
      }
      return entry.isFile() && entry.name.endsWith(".jsonl") ? [path] : [];
    }),
  );
  return nested.flat();
}

function notifyHistoryChanged(): void {
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => {
    for (const subscriber of historySubscribers) subscriber();
  }, 120);
}

function startHistoryWatcher(): void {
  if (historyWatcher) return;
  try {
    historyWatcher = watch(
      CLAUDE_PROJECTS,
      { recursive: true, persistent: false },
      (_event, filename) => {
        if (!filename || !String(filename).endsWith(".jsonl")) return;
        const filePath = join(CLAUDE_PROJECTS, String(filename));
        cache.delete(filePath);
        void stat(filePath)
          .then((info) => {
            if (info.isFile()) indexedFiles?.add(filePath);
          })
          .catch(() => indexedFiles?.delete(filePath))
          .finally(notifyHistoryChanged);
      },
    );
    historyWatcher.on("error", () => {
      historyWatcher?.close();
      historyWatcher = undefined;
      indexedFiles = undefined;
    });
  } catch {
    historyWatcher = undefined;
  }
}

async function historyFiles(): Promise<string[]> {
  if (!indexedFiles) {
    indexedFiles = new Set(await walk(CLAUDE_PROJECTS));
    startHistoryWatcher();
  }
  return [...indexedFiles];
}

export function subscribeClaudeHistory(subscriber: () => void): () => void {
  historySubscribers.add(subscriber);
  startHistoryWatcher();
  return () => historySubscribers.delete(subscriber);
}

type ClaudeSession = {
  pid?: number;
  sessionId?: string;
  procStart?: string;
  status?: string;
};

export function claudeProcessStartMatches(recorded: string, observed: string): boolean {
  const recordedStart = recorded.trim();
  const observedStart = observed.trim();
  if (recordedStart === observedStart) return true;

  const recordedUtc = Date.parse(`${recordedStart} UTC`);
  const observedLocal = Date.parse(observedStart);
  return (
    Number.isFinite(recordedUtc) && Number.isFinite(observedLocal) && recordedUtc === observedLocal
  );
}

async function liveClaudeSessions(): Promise<Map<string, LiveClaudeSession>> {
  let names: string[];
  try {
    names = await readdir(CLAUDE_SESSIONS);
  } catch {
    return new Map();
  }
  const active = new Map<string, LiveClaudeSession>();
  await Promise.all(
    names
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => {
        try {
          const session = JSON.parse(
            await readFile(join(CLAUDE_SESSIONS, name), "utf8"),
          ) as ClaudeSession;
          if (!session.pid || !session.sessionId) return;
          const record = { pid: session.pid, status: session.status };
          if (!session.procStart || isWindows) {
            try {
              process.kill(session.pid, 0);
              active.set(session.sessionId, record);
            } catch (cause) {
              if ((cause as NodeJS.ErrnoException).code === "EPERM") {
                active.set(session.sessionId, record);
              }
            }
            return;
          }
          const { stdout } = await execExecutable("/bin/ps", [
            "-p",
            String(session.pid),
            "-o",
            "lstart=",
          ]);
          if (claudeProcessStartMatches(session.procStart, stdout)) {
            active.set(session.sessionId, record);
          }
        } catch {
          // Stale or concurrently removed session record.
        }
      }),
  );
  return active;
}

export async function liveClaudeSessionPid(sessionId: string): Promise<number | undefined> {
  return (await liveClaudeSessions()).get(sessionId)?.pid;
}

async function readRecentRecords(filePath: string, size: number): Promise<ClaudeHistoryRecord[]> {
  const length = Math.min(size, MAX_HISTORY_BYTES);
  const start = size - length;
  const handle = await openFile(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    let text = buffer.toString("utf8");
    if (start > 0) {
      const firstNewline = text.indexOf("\n");
      text = firstNewline === -1 ? "" : text.slice(firstNewline + 1);
    }
    return text
      .split("\n")
      .filter(Boolean)
      .slice(-MAX_HISTORY_RECORDS)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as ClaudeHistoryRecord];
        } catch {
          return [];
        }
      });
  } finally {
    await handle.close();
  }
}

async function readInitialCwd(filePath: string, size: number): Promise<string | undefined> {
  const length = Math.min(size, MAX_INITIAL_HISTORY_BYTES);
  const handle = await openFile(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    for (const line of buffer.toString("utf8").split("\n")) {
      try {
        const cwd = (JSON.parse(line) as ClaudeHistoryRecord).cwd;
        if (cwd) return cwd;
      } catch {
        // The final buffered line may be partial; keep scanning earlier records.
      }
    }
    return undefined;
  } finally {
    await handle.close();
  }
}

async function parseFile(
  filePath: string,
  sessions: Map<string, LiveClaudeSession>,
): Promise<ClaudeThread> {
  const info = await stat(filePath);
  const cached = cache.get(filePath);
  if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
    const live = sessions.get(cached.thread.id);
    const raygentActive = raygentRunning.has(cached.thread.id);
    return {
      ...cached.thread,
      status: raygentActive ? { type: "active", activeFlags: [] } : liveClaudeThreadStatus(live),
      openElsewhere: Boolean(live) && !raygentActive,
    };
  }
  const [records, initialCwd] = await Promise.all([
    readRecentRecords(filePath, info.size),
    readInitialCwd(filePath, info.size),
  ]);
  const id = records.find((record) => record.sessionId)?.sessionId ?? basename(filePath, ".jsonl");
  const thread = parseClaudeHistory(
    records,
    filePath,
    info.mtimeMs / 1_000,
    sessions.get(id) ?? false,
    initialCwd,
  );
  cache.set(filePath, { mtimeMs: info.mtimeMs, size: info.size, thread });
  return thread;
}

export async function loadClaudeThreads(limit: number): Promise<ClaudeThread[]> {
  const [files, sessions] = await Promise.all([historyFiles(), liveClaudeSessions()]);
  const candidates = (
    await Promise.all(
      files.map(async (filePath) => {
        try {
          return [{ filePath, info: await stat(filePath) }];
        } catch {
          return [];
        }
      }),
    )
  ).flat();
  const threads: ClaudeThread[] = [];
  for (const { filePath } of candidates
    .sort((left, right) => right.info.mtimeMs - left.info.mtimeMs)
    .slice(0, limit)) {
    try {
      threads.push(await parseFile(filePath, sessions));
    } catch {
      // History can be removed while Claude cleanup runs. Keep the remaining sessions.
    }
  }
  return threads;
}

export async function loadClaudeThread(filePath: string): Promise<ClaudeThread> {
  return parseFile(filePath, await liveClaudeSessions());
}

export async function isClaudeSessionLive(sessionId: string): Promise<boolean> {
  return (await liveClaudeSessions()).has(sessionId);
}

export function claudeConfigDir(): string | undefined {
  return process.env.CLAUDE_CONFIG_DIR ? CLAUDE_ROOT : undefined;
}

export function claudeProjectsDir(): string {
  return CLAUDE_PROJECTS;
}

export function setRaygentClaudeRunning(sessionId: string, running: boolean): void {
  if (running) raygentRunning.add(sessionId);
  else raygentRunning.delete(sessionId);
}

export function claudeFileStats(thread: ClaudeThread, turnId: string) {
  const paths = new Set<string>();
  let additions = 0;
  let deletions = 0;
  let lineCountsKnown = true;
  for (const change of thread.fileChanges) {
    if (change.turnId !== turnId) continue;
    paths.add(change.path);
    additions += change.additions;
    deletions += change.deletions;
    lineCountsKnown &&= change.lineCountsKnown;
  }
  return { files: paths.size, additions, deletions, lineCountsKnown };
}

export function renderClaudeActivity(thread: ClaudeThread): string {
  const blocks: string[] = [];
  let bodyLength = 0;
  for (
    let index = thread.activities.length - 1;
    index >= 0 && blocks.length < MAX_ACTIVITY_REPORT_ITEMS;
    index -= 1
  ) {
    const activity = thread.activities[index];
    const detail = activity.detail
      ? activity.kind === "tool"
        ? `\`\`\`json\n${activityDetail(activity.detail)}\n\`\`\``
        : activityDetail(activity.detail)
      : null;
    const block = [`### ${activity.label.slice(0, 200)}`, detail].filter(Boolean).join("\n\n");
    const projected = bodyLength + (blocks.length ? 9 : 0) + block.length;
    if (projected > MAX_ACTIVITY_REPORT_BODY_CHARS) break;
    blocks.push(block);
    bodyLength = projected;
  }
  const files = thread.fileChanges
    .slice(-MAX_ACTIVITY_REPORT_FILES)
    .map(
      (change) =>
        `- \`${change.path.slice(0, 500)}\` · ${change.lineCountsKnown ? `+${change.additions} −${change.deletions}` : "changed"}`,
    );
  const omitted = blocks.length < thread.activities.length;
  return [
    "# Activity inspector",
    omitted
      ? `> Showing the latest ${blocks.length} of ${thread.activities.length} hidden events. Large details are truncated for memory safety.`
      : "> Claude Code reasoning, tool inputs, and recorded file changes.",
    files.length ? `## Files\n\n${files.join("\n")}` : null,
    blocks.length ? blocks.join("\n\n---\n\n") : "_No hidden activity._",
  ]
    .filter(Boolean)
    .join("\n\n");
}
