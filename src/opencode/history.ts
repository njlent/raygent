import type { Preferences } from "../codex/types";
import { execExecutable } from "../agents/platform";
import { findOpenCodeExecutable, isOpenCodeRunning } from "./runner";
import type { OpenCodeExport, OpenCodeFileChange, OpenCodeMessage, OpenCodeThread } from "./types";

const MAX_MESSAGES = 200;
const MAX_ACTIVITIES = 1_000;
const MAX_FILE_CHANGES = 1_000;
const MAX_TEXT_CHARS = 20_000;
const MAX_ACTIVITY_DETAIL_CHARS = 20_000;
const MAX_ACTIVITY_REPORT_ITEMS = 200;
const MAX_ACTIVITY_REPORT_BODY_CHARS = 400_000;
const MAX_ACTIVITY_REPORT_FILES = 100;

type OpenCodeSessionRow = {
  id?: string;
  directory?: string;
  title?: string;
  created?: number;
  updated?: number;
  archived?: number | null;
  parentID?: string | null;
  agent?: string | null;
  model?: string | null;
  active?: number | boolean;
};

function seconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value / 1_000 : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, MAX_TEXT_CHARS) : "";
}

function userText(value: unknown): string {
  const raw = text(value);
  if (!(raw.startsWith('"') && raw.endsWith('"'))) return raw;
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "string" ? parsed.trim().slice(0, MAX_TEXT_CHARS) : raw;
  } catch {
    return raw;
  }
}

function activityDetail(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const detail = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  if (!detail) return undefined;
  return detail.length <= MAX_ACTIVITY_DETAIL_CHARS
    ? detail
    : `${detail.slice(0, MAX_ACTIVITY_DETAIL_CHARS)}\n… [truncated]`;
}

function modelLabel(model: unknown): string | undefined {
  let value = model;
  if (typeof value === "string") {
    const raw = value;
    try {
      value = JSON.parse(value);
    } catch {
      return raw || undefined;
    }
  }
  if (!value || typeof value !== "object") return undefined;
  const modelValue = value as { id?: unknown; providerID?: unknown; variant?: unknown };
  const id = typeof modelValue.id === "string" ? modelValue.id : undefined;
  const provider = typeof modelValue.providerID === "string" ? modelValue.providerID : undefined;
  const variant = typeof modelValue.variant === "string" ? modelValue.variant : undefined;
  if (!id) return undefined;
  return `${provider ? `${provider}/` : ""}${id}${variant && variant !== "default" ? ` · ${variant}` : ""}`;
}

function fileChange(turnId: string, part: Record<string, unknown>): OpenCodeFileChange | null {
  const state = part.state;
  if (!state || typeof state !== "object") return null;
  const metadata = (state as Record<string, unknown>).metadata;
  if (!metadata || typeof metadata !== "object") return null;
  const filediff = (metadata as Record<string, unknown>).filediff;
  if (!filediff || typeof filediff !== "object") return null;
  const values = filediff as Record<string, unknown>;
  if (typeof values.file !== "string") return null;
  return {
    turnId,
    path: values.file,
    additions: typeof values.additions === "number" ? values.additions : 0,
    deletions: typeof values.deletions === "number" ? values.deletions : 0,
    diff:
      typeof values.patch === "string"
        ? values.patch.slice(0, MAX_ACTIVITY_DETAIL_CHARS)
        : undefined,
  };
}

export function parseOpenCodeExport(exported: OpenCodeExport, active = false): OpenCodeThread {
  const info = exported.info ?? {};
  const id = info.id ?? "unknown-opencode-session";
  const messages: OpenCodeMessage[] = [];
  const activities: OpenCodeThread["activities"] = [];
  const fileChanges: OpenCodeFileChange[] = [];
  let currentTurnId = `${id}:initial`;
  let preview = "";
  let latestModel = modelLabel(info.model);
  let latestAgent = info.agent;
  let externallyActive = false;

  for (const [index, message] of (exported.messages ?? []).entries()) {
    const messageInfo = message.info ?? {};
    const messageId = messageInfo.id ?? `${id}:message:${index}`;
    if (messageInfo.role === "user") {
      currentTurnId = messageId;
      const content = (message.parts ?? [])
        .flatMap((part) => {
          if (part.type === "text") return [userText(part.text)];
          if (part.type === "file") {
            const name =
              typeof part.filename === "string"
                ? part.filename
                : typeof part.url === "string"
                  ? part.url
                  : "attachment";
            return [`[File: ${name}]`];
          }
          return [];
        })
        .filter(Boolean)
        .join("\n\n")
        .slice(0, MAX_TEXT_CHARS);
      if (!content) continue;
      if (!preview) preview = content;
      messages.push({
        id: messageId,
        turnId: currentTurnId,
        role: "user",
        label: "You",
        text: content,
        timestamp: seconds(messageInfo.time?.created),
      });
      continue;
    }
    if (messageInfo.role !== "assistant") continue;
    if (messageInfo.time?.completed === undefined && !messageInfo.finish) externallyActive = true;

    const turnId = messageInfo.parentID ?? currentTurnId;
    const content = (message.parts ?? [])
      .flatMap((part) => (part.type === "text" ? [text(part.text)] : []))
      .filter(Boolean)
      .join("\n\n")
      .slice(0, MAX_TEXT_CHARS);
    if (content) {
      messages.push({
        id: messageId,
        turnId,
        role: "assistant",
        label: "OpenCode",
        text: content,
        timestamp: seconds(messageInfo.time?.completed ?? messageInfo.time?.created),
      });
    }
    if (messageInfo.modelID) {
      latestModel = `${messageInfo.providerID ? `${messageInfo.providerID}/` : ""}${messageInfo.modelID}`;
    }
    if (messageInfo.agent) latestAgent = messageInfo.agent;

    for (const part of message.parts ?? []) {
      if (part.type === "reasoning") {
        activities.push({
          turnId,
          label: "Reasoning",
          kind: "reasoning",
          detail: activityDetail(part.text),
        });
        continue;
      }
      if (part.type !== "tool") continue;
      const state = part.state && typeof part.state === "object" ? part.state : undefined;
      const stateValues = state as Record<string, unknown> | undefined;
      const label =
        typeof stateValues?.title === "string"
          ? stateValues.title
          : typeof part.tool === "string"
            ? part.tool
            : "Tool call";
      activities.push({
        turnId,
        label,
        kind: "tool",
        detail: activityDetail({
          tool: part.tool,
          status: stateValues?.status,
          input: stateValues?.input,
          output: stateValues?.output,
        }),
      });
      const change = fileChange(turnId, part);
      if (change && stateValues?.status === "completed") fileChanges.push(change);
    }
  }

  const createdAt = seconds(info.time?.created) ?? 0;
  const updatedAt = seconds(info.time?.updated) ?? createdAt;
  return {
    id,
    title: info.title?.trim() || preview.split("\n")[0] || "Untitled OpenCode session",
    preview,
    cwd: info.directory || "",
    createdAt,
    updatedAt,
    status:
      active || externallyActive || isOpenCodeRunning(id)
        ? { type: "active", activeFlags: [] }
        : { type: "idle" },
    archived: Boolean(info.time?.archived),
    model: latestModel,
    agent: latestAgent,
    messages: messages.reverse().slice(0, MAX_MESSAGES),
    activities: activities.slice(-MAX_ACTIVITIES),
    fileChanges: fileChanges.slice(-MAX_FILE_CHANGES),
  };
}

export function sameOpenCodeThreadSnapshot(current: OpenCodeThread, next: OpenCodeThread): boolean {
  return (
    current.id === next.id &&
    current.updatedAt === next.updatedAt &&
    current.status.type === next.status.type &&
    (current.status.type !== "active" ||
      (next.status.type === "active" &&
        current.status.activeFlags.join("\0") === next.status.activeFlags.join("\0"))) &&
    current.messages.length === next.messages.length &&
    current.activities.length === next.activities.length &&
    current.fileChanges.length === next.fileChanges.length
  );
}

export function parseOpenCodeJson<T>(stdout: string, operation: string): T {
  const normalized = stdout.replace(/^\uFEFF/, "").trim();
  if (!normalized) throw new Error(`OpenCode ${operation} returned no JSON output.`);
  try {
    return JSON.parse(normalized) as T;
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`OpenCode ${operation} returned invalid JSON: ${detail}`);
  }
}

async function execOpenCodeJson<T>(
  executable: string,
  args: string[],
  operation: string,
  options: { timeout: number; maxBuffer: number },
): Promise<T> {
  let failure: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { stdout } = await execExecutable(executable, args, options);
    try {
      return parseOpenCodeJson<T>(stdout, operation);
    } catch (cause) {
      failure = cause;
    }
  }
  throw failure;
}

function parseRows(rows: Array<Record<string, unknown>>): OpenCodeSessionRow[] {
  return rows.flatMap((row) => {
    if (typeof row.value !== "string") return [row as OpenCodeSessionRow];
    try {
      return [JSON.parse(row.value) as OpenCodeSessionRow];
    } catch {
      return [];
    }
  });
}

export async function loadOpenCodeThreads(
  limit: number,
  includeSubagents: boolean,
  preferences: Pick<Preferences, "opencodeExecutable">,
): Promise<OpenCodeThread[]> {
  const executable = await findOpenCodeExecutable(preferences.opencodeExecutable);
  const safeLimit = Math.max(1, Math.min(1_000, Math.trunc(limit) || 50));
  const parentFilter = includeSubagents ? "" : "AND parent_id IS NULL";
  const query = `SELECT json_object('id',id,'directory',directory,'title',title,'created',time_created,'updated',time_updated,'archived',time_archived,'parentID',parent_id,'agent',agent,'model',model,'active',EXISTS(SELECT 1 FROM message WHERE message.session_id=session.id AND json_extract(message.data,'$.role')='assistant' AND json_extract(message.data,'$.time.completed') IS NULL AND json_extract(message.data,'$.finish') IS NULL AND message.time_created=(SELECT MAX(latest.time_created) FROM message AS latest WHERE latest.session_id=session.id AND json_extract(latest.data,'$.role')='assistant'))) AS value FROM session WHERE 1=1 ${parentFilter} ORDER BY time_updated DESC LIMIT ${safeLimit}`;
  const rows = await execOpenCodeJson<Array<Record<string, unknown>>>(
    executable,
    ["db", query, "--format", "json"],
    "history query",
    {
      timeout: 10_000,
      maxBuffer: 4 * 1_024 * 1_024,
    },
  );
  return parseRows(rows).flatMap((row) => {
    if (!row.id) return [];
    const createdAt = seconds(row.created) ?? 0;
    const updatedAt = seconds(row.updated) ?? createdAt;
    return [
      {
        id: row.id,
        title: row.title?.trim() || "Untitled OpenCode session",
        preview: row.title?.trim() || "",
        cwd: row.directory || "",
        createdAt,
        updatedAt,
        status:
          row.active === 1 || row.active === true || isOpenCodeRunning(row.id)
            ? ({ type: "active", activeFlags: [] } as const)
            : ({ type: "idle" } as const),
        archived: Boolean(row.archived),
        model: modelLabel(row.model),
        agent: row.agent ?? undefined,
        messages: [],
        activities: [],
        fileChanges: [],
      },
    ];
  });
}

export async function loadOpenCodeThread(
  sessionId: string,
  preferences: Pick<Preferences, "opencodeExecutable">,
): Promise<OpenCodeThread> {
  const executable = await findOpenCodeExecutable(preferences.opencodeExecutable);
  const exported = await execOpenCodeJson<OpenCodeExport>(
    executable,
    ["export", sessionId],
    "session export",
    {
      timeout: 15_000,
      maxBuffer: 16 * 1_024 * 1_024,
    },
  );
  return parseOpenCodeExport(exported, isOpenCodeRunning(sessionId));
}

export function openCodeFileStats(thread: OpenCodeThread, turnId: string) {
  const paths = new Set<string>();
  let additions = 0;
  let deletions = 0;
  for (const change of thread.fileChanges) {
    if (change.turnId !== turnId) continue;
    paths.add(change.path);
    additions += change.additions;
    deletions += change.deletions;
  }
  return { files: paths.size, additions, deletions };
}

export function renderOpenCodeActivity(thread: OpenCodeThread): string {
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
        ? `\`\`\`json\n${activity.detail}\n\`\`\``
        : activity.detail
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
      (change) => `- \`${change.path.slice(0, 500)}\` · +${change.additions} −${change.deletions}`,
    );
  const omitted = blocks.length < thread.activities.length;
  return [
    "# Activity inspector",
    omitted
      ? `> Showing the latest ${blocks.length} of ${thread.activities.length} hidden events. Large details are truncated for memory safety.`
      : "> OpenCode reasoning, tool inputs, outputs, and recorded file changes.",
    files.length ? `## Files\n\n${files.join("\n")}` : null,
    blocks.length ? blocks.join("\n\n---\n\n") : "_No hidden activity._",
  ]
    .filter(Boolean)
    .join("\n\n");
}
