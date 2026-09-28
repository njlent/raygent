import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { estimateOpenAICost } from "../agents/pricing";

export type CodexTokenTotals = {
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
};

export type CodexCostTotals = CodexTokenTotals & {
  requests: number;
  estimatedCost: number;
  pricedTokens: number;
  unpricedTokens: number;
};

export type CodexLocalUsageSummary = CodexCostTotals & {
  sessions: number;
  updatedAt: number;
  models: Record<string, CodexCostTotals>;
  daily: Record<string, CodexCostTotals>;
};

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function token(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

function tokenTotals(value: unknown): CodexTokenTotals | undefined {
  const usage = object(value);
  if (!usage) return undefined;
  return {
    inputTokens: token(usage.input_tokens),
    cachedInputTokens: Math.max(
      token(usage.cached_input_tokens),
      token(usage.cache_read_input_tokens),
    ),
    cacheWriteInputTokens: token(usage.cache_write_input_tokens),
    outputTokens: token(usage.output_tokens),
  };
}

function lineString(line: string, field: string, from = 0): string | undefined {
  const marker = `"${field}":"`;
  const start = line.indexOf(marker, from);
  if (start < 0) return undefined;
  const valueStart = start + marker.length;
  const end = line.indexOf('"', valueStart);
  return end < 0 ? undefined : line.slice(valueStart, end);
}

function lineTokenTotals(line: string, field: string): CodexTokenTotals | undefined {
  const marker = `"${field}":{`;
  const start = line.indexOf(marker);
  if (start < 0) return undefined;
  const end = line.indexOf("}", start + marker.length);
  if (end < 0) return undefined;
  const value = line.slice(start + marker.length, end);
  const fieldToken = (name: string) => {
    const match = new RegExp(`"${name}":(-?\\d+(?:\\.\\d+)?)`).exec(value);
    return token(match ? Number(match[1]) : undefined);
  };
  return {
    inputTokens: fieldToken("input_tokens"),
    cachedInputTokens: Math.max(
      fieldToken("cached_input_tokens"),
      fieldToken("cache_read_input_tokens"),
    ),
    cacheWriteInputTokens: fieldToken("cache_write_input_tokens"),
    outputTokens: fieldToken("output_tokens"),
  };
}

function emptyTotals(): CodexCostTotals {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    requests: 0,
    estimatedCost: 0,
    pricedTokens: 0,
    unpricedTokens: 0,
  };
}

function subtract(current: CodexTokenTotals, previous?: CodexTokenTotals): CodexTokenTotals {
  return {
    inputTokens: Math.max(0, current.inputTokens - (previous?.inputTokens ?? 0)),
    cachedInputTokens: Math.max(0, current.cachedInputTokens - (previous?.cachedInputTokens ?? 0)),
    cacheWriteInputTokens: Math.max(
      0,
      current.cacheWriteInputTokens - (previous?.cacheWriteInputTokens ?? 0),
    ),
    outputTokens: Math.max(0, current.outputTokens - (previous?.outputTokens ?? 0)),
  };
}

function addUsage(target: CodexCostTotals, usage: CodexTokenTotals, model: string): void {
  const totalTokens = usage.inputTokens + usage.outputTokens;
  const estimate = estimateOpenAICost(model, usage);
  target.inputTokens += usage.inputTokens;
  target.cachedInputTokens += usage.cachedInputTokens;
  target.cacheWriteInputTokens += usage.cacheWriteInputTokens;
  target.outputTokens += usage.outputTokens;
  target.requests += 1;
  target.estimatedCost += estimate?.usd ?? 0;
  target.pricedTokens += estimate ? totalTokens : 0;
  target.unpricedTokens += estimate ? 0 : totalTokens;
}

function recordFingerprint(timestamp: string, model: string, usage: CodexTokenTotals): string {
  return [
    timestamp,
    model,
    usage.inputTokens,
    usage.cachedInputTokens,
    usage.cacheWriteInputTokens,
    usage.outputTokens,
  ].join("|");
}

function createAccumulator() {
  const summary: CodexLocalUsageSummary = {
    ...emptyTotals(),
    sessions: 0,
    updatedAt: 0,
    models: {},
    daily: {},
  };
  const seen = new Set<string>();

  return {
    startFile(initialModel = "Unknown model") {
      let model = initialModel;
      let previousTotal: CodexTokenTotals | undefined;
      let hasUsage = false;
      const addTokenUsage = (
        timestamp: string,
        observedModel: string,
        last: CodexTokenTotals | undefined,
        total: CodexTokenTotals | undefined,
      ) => {
        const usage = last ?? (total ? subtract(total, previousTotal) : undefined);
        if (total) previousTotal = total;
        if (!usage || (!usage.inputTokens && !usage.outputTokens)) return;
        const fingerprint = recordFingerprint(timestamp, observedModel, usage);
        if (seen.has(fingerprint)) return;
        seen.add(fingerprint);
        hasUsage = true;
        addUsage(summary, usage, observedModel);
        const modelTotals = (summary.models[observedModel] ??= emptyTotals());
        addUsage(modelTotals, usage, observedModel);
        const parsedTimestamp = Date.parse(timestamp);
        if (Number.isFinite(parsedTimestamp)) {
          summary.updatedAt = Math.max(summary.updatedAt, parsedTimestamp);
          const day = new Date(parsedTimestamp).toISOString().slice(0, 10);
          const dailyTotals = (summary.daily[day] ??= emptyTotals());
          addUsage(dailyTotals, usage, observedModel);
        }
      };
      return {
        add(value: unknown) {
          const record = object(value);
          const payload = object(record?.payload);
          if (record?.type === "turn_context") {
            if (typeof payload?.model === "string" && payload.model.trim()) model = payload.model;
            return;
          }
          if (record?.type !== "event_msg" || payload?.type !== "token_count") return;
          const info = object(payload.info);
          const total = tokenTotals(info?.total_token_usage);
          const last = tokenTotals(info?.last_token_usage);
          const observedModel =
            (typeof info?.model === "string" && info.model) ||
            (typeof payload.model === "string" && payload.model) ||
            model;
          const timestamp = typeof record.timestamp === "string" ? record.timestamp : "";
          addTokenUsage(timestamp, observedModel, last, total);
        },
        addLine(line: string) {
          if (line.includes('"type":"turn_context"')) {
            const payloadStart = line.indexOf('"payload":');
            const observedModel =
              lineString(line, "model", payloadStart) ??
              lineString(line, "model_name", payloadStart);
            if (observedModel?.trim()) model = observedModel;
            return;
          }
          if (!line.includes('"type":"token_count"')) return;
          const infoStart = line.indexOf('"info":');
          const usageStart = line.indexOf('"last_token_usage":', infoStart);
          const observedModel =
            (usageStart > infoStart ? lineString(line, "model", infoStart) : undefined) ?? model;
          addTokenUsage(
            lineString(line, "timestamp") ?? "",
            observedModel,
            lineTokenTotals(line, "last_token_usage"),
            lineTokenTotals(line, "total_token_usage"),
          );
        },
        finish() {
          if (hasUsage) summary.sessions += 1;
        },
      };
    },
    finish() {
      return summary;
    },
  };
}

export function summarizeCodexUsageRecords(records: unknown[]): CodexLocalUsageSummary {
  const accumulator = createAccumulator();
  const file = accumulator.startFile();
  records.forEach((record) => file.add(record));
  file.finish();
  return accumulator.finish();
}

export function summarizeCodexUsageLines(lines: string[]): CodexLocalUsageSummary {
  const accumulator = createAccumulator();
  const file = accumulator.startFile();
  lines.forEach((line) => file.addLine(line));
  file.finish();
  return accumulator.finish();
}

async function jsonlFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return files;
    throw error;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await jsonlFiles(path)));
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path);
  }
  return files;
}

// Raycast caps command heaps at 100 MB. Usage fields occur near the start of JSONL rows,
// so bound embedded tool outputs instead of retaining multi-megabyte rows in memory.
const MAX_USAGE_LINE_BYTES = 1024 * 1024;

async function* boundedLines(path: string): AsyncGenerator<string> {
  let chunks: Buffer[] = [];
  let length = 0;

  const append = (segment: Buffer) => {
    const remaining = MAX_USAGE_LINE_BYTES - length;
    if (remaining <= 0) return;
    const kept = segment.subarray(0, remaining);
    chunks.push(kept);
    length += kept.length;
  };
  const takeLine = () => {
    const line = Buffer.concat(chunks, length).toString("utf8").replace(/\r$/, "");
    chunks = [];
    length = 0;
    return line;
  };

  for await (const value of createReadStream(path)) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      if (newline < 0) {
        append(chunk.subarray(start));
        break;
      }
      append(chunk.subarray(start, newline));
      yield takeLine();
      start = newline + 1;
    }
  }
  if (length) yield takeLine();
}

export async function collectCodexLocalUsage(
  codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex"),
): Promise<CodexLocalUsageSummary> {
  const accumulator = createAccumulator();
  const files = [
    ...(await jsonlFiles(join(codexHome, "sessions"))),
    ...(await jsonlFiles(join(codexHome, "archived_sessions"))),
  ];
  for (const path of files) {
    const file = accumulator.startFile();
    for await (const line of boundedLines(path)) {
      if (!line.trim()) continue;
      file.addLine(line);
    }
    file.finish();
  }
  return accumulator.finish();
}
