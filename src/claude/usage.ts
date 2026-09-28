import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

import {
  formatCompact,
  formatCost,
  formatCostCoverage,
  formatDateTime,
  formatInteger,
  formatPercent,
  type AgentUsageReport,
  type UsageMetric,
} from "../agents/usage";
import { API_PRICING_CHECKED_ON, estimateAnthropicCost } from "../agents/pricing";
import { claudeProjectsDir } from "./history";
import {
  claudeOAuthUsageToRateLimits,
  fetchClaudeOAuthUsage,
  type ClaudeOAuthUsage,
} from "./oauth-usage";
import type { ClaudeRateLimitCache } from "./quota";

type ClaudeTokenUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  web_search_requests?: number;
  server_tool_use?: { web_search_requests?: number };
};

export type ClaudeUsageRecord = {
  requestId?: string;
  sessionId?: string;
  session_id?: string;
  timestamp?: string;
  message?: {
    id?: string;
    model?: string;
    role?: string;
    usage?: ClaudeTokenUsage;
  };
};

export type ClaudeUsageSummary = {
  sessions: number;
  responses: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  webSearches: number;
  estimatedCost: number;
  pricedTokens: number;
  unpricedTokens: number;
  updatedAt: number;
  models: Record<
    string,
    {
      responses: number;
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheCreationTokens: number;
      estimatedCost: number;
      pricedTokens: number;
      unpricedTokens: number;
    }
  >;
  dailyTokens: Record<string, number>;
  dailyCosts: Record<string, number>;
  dailyPricedTokens: Record<string, number>;
};

function token(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function emptySummary(): ClaudeUsageSummary {
  return {
    sessions: 0,
    responses: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    webSearches: 0,
    estimatedCost: 0,
    pricedTokens: 0,
    unpricedTokens: 0,
    updatedAt: 0,
    models: {},
    dailyTokens: {},
    dailyCosts: {},
    dailyPricedTokens: {},
  };
}

function createAccumulator() {
  const summary = emptySummary();
  const sessions = new Set<string>();
  const responses = new Set<string>();

  return {
    add(record: ClaudeUsageRecord, fallbackKey: string) {
      const sessionId = record.sessionId ?? record.session_id;
      if (sessionId) sessions.add(sessionId);
      const usage = record.message?.usage;
      if (record.message?.role !== "assistant" || !usage) return;
      const responseKey = record.requestId || record.message.id || fallbackKey;
      if (responses.has(responseKey)) return;
      responses.add(responseKey);

      const inputTokens = token(usage.input_tokens);
      const outputTokens = token(usage.output_tokens);
      const cacheReadTokens = token(usage.cache_read_input_tokens);
      const cacheCreationTokens = token(usage.cache_creation_input_tokens);
      const total = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;
      summary.inputTokens += inputTokens;
      summary.outputTokens += outputTokens;
      summary.cacheReadTokens += cacheReadTokens;
      summary.cacheCreationTokens += cacheCreationTokens;
      summary.webSearches += token(
        usage.server_tool_use?.web_search_requests ?? usage.web_search_requests,
      );

      const model = record.message.model || "Unknown model";
      const estimate = estimateAnthropicCost(model, {
        inputTokens,
        outputTokens,
        cachedInputTokens: cacheReadTokens,
        cacheWriteInputTokens: cacheCreationTokens,
      });
      summary.estimatedCost += estimate?.usd ?? 0;
      summary.pricedTokens += estimate ? total : 0;
      summary.unpricedTokens += estimate ? 0 : total;
      const modelUsage = (summary.models[model] ??= {
        responses: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        estimatedCost: 0,
        pricedTokens: 0,
        unpricedTokens: 0,
      });
      modelUsage.responses += 1;
      modelUsage.inputTokens += inputTokens;
      modelUsage.outputTokens += outputTokens;
      modelUsage.cacheReadTokens += cacheReadTokens;
      modelUsage.cacheCreationTokens += cacheCreationTokens;
      modelUsage.estimatedCost += estimate?.usd ?? 0;
      modelUsage.pricedTokens += estimate ? total : 0;
      modelUsage.unpricedTokens += estimate ? 0 : total;

      const timestamp = record.timestamp ? Date.parse(record.timestamp) : Number.NaN;
      if (Number.isFinite(timestamp)) {
        summary.updatedAt = Math.max(summary.updatedAt, timestamp);
        const date = new Date(timestamp).toISOString().slice(0, 10);
        summary.dailyTokens[date] = (summary.dailyTokens[date] ?? 0) + total;
        summary.dailyCosts[date] = (summary.dailyCosts[date] ?? 0) + (estimate?.usd ?? 0);
        summary.dailyPricedTokens[date] =
          (summary.dailyPricedTokens[date] ?? 0) + (estimate ? total : 0);
      }
    },
    finish() {
      summary.sessions = sessions.size;
      summary.responses = responses.size;
      return summary;
    },
  };
}

export function summarizeClaudeUsageRecords(records: ClaudeUsageRecord[]): ClaudeUsageSummary {
  const accumulator = createAccumulator();
  records.forEach((record, index) => accumulator.add(record, String(index)));
  return accumulator.finish();
}

async function jsonlFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await jsonlFiles(path)));
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(path);
  }
  return files;
}

export async function collectClaudeLocalUsage(): Promise<ClaudeUsageSummary> {
  const accumulator = createAccumulator();
  const files = await jsonlFiles(claudeProjectsDir());
  for (const path of files) {
    let lineNumber = 0;
    const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
    for await (const line of lines) {
      lineNumber += 1;
      if (!line.trim()) continue;
      try {
        accumulator.add(JSON.parse(line) as ClaudeUsageRecord, `${basename(path)}:${lineNumber}`);
      } catch {
        // Ignore a partial final line from a session that is still being written.
      }
    }
  }
  return accumulator.finish();
}

function claudeMoney(value: number, currency = "USD", decimalPlaces = 2): string {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    minimumFractionDigits: decimalPlaces,
    maximumFractionDigits: decimalPlaces,
  }).format(value);
}

function accountMetrics(usage: ClaudeOAuthUsage | null): UsageMetric[] {
  if (!usage) return [];
  const extra = usage.extra_usage;
  const spend = usage.spend;
  const currency = extra?.currency || spend?.used?.currency || "USD";
  const decimals = extra?.decimal_places ?? spend?.used?.exponent ?? 2;
  const metrics: UsageMetric[] = [];
  if (typeof extra?.is_enabled === "boolean" || typeof spend?.enabled === "boolean") {
    const enabled = extra?.is_enabled ?? spend?.enabled;
    metrics.push({
      title: "Extra usage",
      value: enabled ? "Enabled" : "Disabled",
      detail: extra?.disabled_reason || spend?.disabled_reason || undefined,
    });
  }
  if (typeof extra?.used_credits === "number") {
    metrics.push({
      title: "Extra usage spent",
      value: claudeMoney(extra.used_credits, currency, decimals),
    });
  } else if (typeof spend?.used?.amount_minor === "number") {
    metrics.push({
      title: "Extra usage spent",
      value: claudeMoney(
        spend.used.amount_minor / 10 ** (spend.used.exponent ?? 2),
        spend.used.currency || currency,
        spend.used.exponent ?? decimals,
      ),
    });
  }
  if (typeof extra?.monthly_limit === "number") {
    metrics.push({
      title: "Extra usage monthly limit",
      value: claudeMoney(extra.monthly_limit, currency, decimals),
    });
  } else if (typeof spend?.limit?.amount_minor === "number") {
    metrics.push({
      title: "Extra usage limit",
      value: claudeMoney(
        spend.limit.amount_minor / 10 ** (spend.limit.exponent ?? 2),
        spend.limit.currency || currency,
        spend.limit.exponent ?? decimals,
      ),
    });
  }
  if (typeof usage.member_dashboard_available === "boolean") {
    metrics.push({
      title: "Member usage dashboard",
      value: usage.member_dashboard_available ? "Available" : "Unavailable",
    });
  }
  return metrics;
}

function quotaGroup(
  cache: ClaudeRateLimitCache | null,
  liveUsage: ClaudeOAuthUsage | null,
  liveError?: string,
): AgentUsageReport["groups"][number] {
  if (!cache || !Object.keys(cache.windows).length) {
    return {
      id: "claude-quota",
      title: "Plan quota",
      subtitle: liveError || "Claude did not report a plan quota",
      availability: "limited",
      metrics: [{ title: "Current quota", value: "Unavailable", detail: liveError }],
    };
  }
  const metrics: UsageMetric[] = Object.entries(cache.windows).flatMap(([type, window]) => {
    const used = window.utilization === undefined ? undefined : window.utilization * 100;
    return [
      {
        title: window.displayName || type.replaceAll("_", " "),
        value:
          used === undefined
            ? window.status
            : `${formatPercent(used)} used · ${formatPercent(100 - used)} remaining`,
        detail: [
          window.severity || window.status,
          window.isActive === undefined
            ? undefined
            : window.isActive
              ? "active limit"
              : "inactive limit",
          `resets ${formatDateTime(window.resetsAt)}`,
        ]
          .filter(Boolean)
          .join(" · "),
        progress:
          used === undefined
            ? undefined
            : {
                usedPercent: used,
                remainingPercent: 100 - used,
                resetsAt: window.resetsAt,
              },
      },
      ...(window.overageStatus
        ? [
            {
              title: `${type.replaceAll("_", " ")} overage`,
              value: window.overageStatus,
              detail:
                window.overageDisabledReason || `Resets ${formatDateTime(window.overageResetsAt)}`,
            },
          ]
        : []),
    ];
  });
  metrics.push(...accountMetrics(liveUsage));
  return {
    id: "claude-quota",
    title: "Plan quota",
    subtitle: liveUsage
      ? "Live Claude.ai plan usage from the existing Claude Code login"
      : `Last observed ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(cache.updatedAt))}${liveError ? ` · ${liveError}` : ""}`,
    availability: "available",
    metrics,
  };
}

function dailyMarkdown(summary: ClaudeUsageSummary): string | undefined {
  const days = Object.entries(summary.dailyTokens).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  if (!days.length) return undefined;
  return [
    "#### Daily local token activity",
    "| Date | Tokens | API cost estimate |",
    "| --- | ---: | ---: |",
    ...days.map(
      ([date, tokens]) =>
        `| ${date} | ${formatInteger(tokens)} | ${summary.dailyPricedTokens[date] ? formatCost(summary.dailyCosts[date] ?? 0) : "Unavailable"} |`,
    ),
  ].join("\n");
}

export async function collectClaudeUsage(): Promise<AgentUsageReport> {
  const [summary, quotaModule, liveUsageResult] = await Promise.all([
    collectClaudeLocalUsage(),
    import("./quota"),
    fetchClaudeOAuthUsage().then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    ),
  ]);
  let quota = await quotaModule.loadClaudeRateLimits();
  let liveUsage: ClaudeOAuthUsage | null = null;
  let liveError: string | undefined;
  if (liveUsageResult.status === "fulfilled") {
    liveUsage = liveUsageResult.value;
    quota = claudeOAuthUsageToRateLimits(liveUsage);
    await quotaModule.storeClaudeRateLimitCache(quota);
  } else {
    liveError =
      liveUsageResult.reason instanceof Error
        ? liveUsageResult.reason.message
        : "Claude live quota is unavailable";
  }
  const total =
    summary.inputTokens +
    summary.outputTokens +
    summary.cacheReadTokens +
    summary.cacheCreationTokens;
  const modelMetrics = Object.entries(summary.models)
    .sort(([, left], [, right]) => {
      const leftTotal =
        left.inputTokens + left.outputTokens + left.cacheReadTokens + left.cacheCreationTokens;
      const rightTotal =
        right.inputTokens + right.outputTokens + right.cacheReadTokens + right.cacheCreationTokens;
      return rightTotal - leftTotal;
    })
    .map(([model, usage]) => {
      const modelTotal =
        usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens;
      return {
        title: model,
        value: `${formatInteger(modelTotal)} tokens · ${usage.pricedTokens ? `${formatCost(usage.estimatedCost)} est.` : "Cost unavailable"}`,
        detail: `${formatInteger(usage.inputTokens)} input · ${formatInteger(usage.outputTokens)} output · ${formatInteger(usage.cacheReadTokens)} cache read · ${formatInteger(usage.cacheCreationTokens)} cache write · ${formatCostCoverage(usage.pricedTokens, modelTotal)}`,
      };
    });

  return {
    id: "claude",
    title: "Claude Code",
    subtitle: "Live plan quota from the existing Claude Code login and local transcript usage",
    updatedAt: Math.max(summary.updatedAt, quota?.updatedAt ?? 0) || Date.now(),
    groups: [
      quotaGroup(quota, liveUsage, liveError),
      {
        id: "claude-local-usage",
        title: "Local usage",
        subtitle: "Deduplicated across Claude Code JSONL histories on this machine",
        availability: "available",
        metrics: [
          { title: "Total tokens", value: formatInteger(total), detail: formatCompact(total) },
          { title: "Input tokens", value: formatInteger(summary.inputTokens) },
          { title: "Output tokens", value: formatInteger(summary.outputTokens) },
          { title: "Cache read tokens", value: formatInteger(summary.cacheReadTokens) },
          { title: "Cache creation tokens", value: formatInteger(summary.cacheCreationTokens) },
          {
            title: "Estimated API cost",
            value: summary.pricedTokens ? formatCost(summary.estimatedCost) : "Unavailable",
            detail: `${formatCostCoverage(summary.pricedTokens, total)} · Public Anthropic API prices checked ${API_PRICING_CHECKED_ON}, using 5-minute cache writes; not billed spend`,
          },
          { title: "Sessions", value: formatInteger(summary.sessions) },
          { title: "API responses", value: formatInteger(summary.responses) },
          { title: "Web searches", value: formatInteger(summary.webSearches) },
        ],
        series: Object.entries(summary.dailyTokens)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([label, value]) => ({ label, value })),
        markdown: dailyMarkdown(summary),
      },
      {
        id: "claude-models",
        title: "Model usage",
        subtitle: `${modelMetrics.length} locally observed model${modelMetrics.length === 1 ? "" : "s"}`,
        availability: modelMetrics.length ? "available" : "limited",
        metrics: modelMetrics,
      },
    ],
  };
}
