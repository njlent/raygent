import type { Preferences } from "../codex/types";
import { formatCompact, formatCost, formatInteger, type AgentUsageReport } from "../agents/usage";
import { execExecutable } from "../agents/platform";
import { findOpenCodeExecutable } from "./runner";

type OpenCodeTotalsRow = {
  sessions?: number;
  messages?: number;
  cost?: number;
  input?: number;
  output?: number;
  reasoning?: number;
  cache_read?: number;
  cache_write?: number;
  first_created?: number | null;
  last_updated?: number | null;
};

type OpenCodeModelRow = OpenCodeTotalsRow & { model?: string | null };
type OpenCodeDailyRow = OpenCodeTotalsRow & { date?: string };

function value(number: number | null | undefined): number {
  return typeof number === "number" && Number.isFinite(number) ? number : 0;
}

function rowTokens(row: OpenCodeTotalsRow): number {
  return (
    value(row.input) +
    value(row.output) +
    value(row.reasoning) +
    value(row.cache_read) +
    value(row.cache_write)
  );
}

function modelLabel(raw: string | null | undefined): string {
  if (!raw) return "Unknown model";
  try {
    const model = JSON.parse(raw) as { id?: unknown; providerID?: unknown; variant?: unknown };
    if (typeof model.id !== "string") return raw;
    const provider = typeof model.providerID === "string" ? `${model.providerID}/` : "";
    const variant =
      typeof model.variant === "string" && model.variant !== "default" ? ` · ${model.variant}` : "";
    return `${provider}${model.id}${variant}`;
  } catch {
    return raw;
  }
}

async function query<T>(executable: string, sql: string): Promise<T[]> {
  const { stdout } = await execExecutable(executable, ["db", sql, "--format", "json"], {
    timeout: 20_000,
    maxBuffer: 4 * 1_024 * 1_024,
  });
  const parsed = JSON.parse(stdout) as unknown;
  if (!Array.isArray(parsed)) throw new Error("OpenCode returned an invalid usage query result.");
  return parsed as T[];
}

export async function collectOpenCodeUsageFromExecutable(
  executable: string,
): Promise<AgentUsageReport> {
  const totalsSql =
    "SELECT COUNT(*) AS sessions, (SELECT COUNT(*) FROM message) AS messages, COALESCE(SUM(cost),0) AS cost, COALESCE(SUM(tokens_input),0) AS input, COALESCE(SUM(tokens_output),0) AS output, COALESCE(SUM(tokens_reasoning),0) AS reasoning, COALESCE(SUM(tokens_cache_read),0) AS cache_read, COALESCE(SUM(tokens_cache_write),0) AS cache_write, MIN(time_created) AS first_created, MAX(time_updated) AS last_updated FROM session";
  const modelsSql =
    "SELECT model, COUNT(*) AS sessions, COALESCE(SUM(cost),0) AS cost, COALESCE(SUM(tokens_input),0) AS input, COALESCE(SUM(tokens_output),0) AS output, COALESCE(SUM(tokens_reasoning),0) AS reasoning, COALESCE(SUM(tokens_cache_read),0) AS cache_read, COALESCE(SUM(tokens_cache_write),0) AS cache_write FROM session GROUP BY model ORDER BY cost DESC, sessions DESC";
  const dailySql =
    "SELECT date(time_created / 1000, 'unixepoch') AS date, COUNT(*) AS sessions, COALESCE(SUM(cost),0) AS cost, COALESCE(SUM(tokens_input),0) AS input, COALESCE(SUM(tokens_output),0) AS output, COALESCE(SUM(tokens_reasoning),0) AS reasoning, COALESCE(SUM(tokens_cache_read),0) AS cache_read, COALESCE(SUM(tokens_cache_write),0) AS cache_write FROM session GROUP BY date ORDER BY date";
  // OpenCode runs migration setup for each `db` process and can lock its own
  // database when several read-only queries start at the same time.
  const totalsRows = await query<OpenCodeTotalsRow>(executable, totalsSql);
  const modelRows = await query<OpenCodeModelRow>(executable, modelsSql);
  const dailyRows = await query<OpenCodeDailyRow>(executable, dailySql);
  const totals = totalsRows[0] ?? {};
  const totalTokens = rowTokens(totals);
  const modelMetrics = modelRows.map((row) => {
    const tokens = rowTokens(row);
    return {
      title: modelLabel(row.model),
      value: `${formatInteger(tokens)} tokens · ${formatCost(value(row.cost))}`,
      detail: `${formatInteger(value(row.input))} input · ${formatInteger(value(row.output))} output · ${formatInteger(value(row.reasoning))} reasoning · ${formatInteger(value(row.cache_read))} cache read · ${formatInteger(value(row.cache_write))} cache write`,
    };
  });
  const dailyMarkdown = dailyRows.length
    ? [
        "#### Daily local usage",
        "| Date | Sessions | Tokens | Recorded API cost |",
        "| --- | ---: | ---: | ---: |",
        ...dailyRows.map((row) => {
          const tokens = rowTokens(row);
          return `| ${row.date ?? "Unknown"} | ${formatInteger(value(row.sessions))} | ${formatInteger(tokens)} | ${formatCost(value(row.cost))} |`;
        }),
      ].join("\n")
    : undefined;

  return {
    id: "opencode",
    title: "OpenCode",
    subtitle: "Local usage across OpenCode App and CLI sessions",
    updatedAt: value(totals.last_updated) || Date.now(),
    groups: [
      {
        id: "opencode-local-usage",
        title: "Local usage",
        subtitle: "Session totals from the shared OpenCode database",
        availability: "available",
        metrics: [
          {
            title: "Total tokens",
            value: formatInteger(totalTokens),
            detail: formatCompact(totalTokens),
          },
          { title: "Input tokens", value: formatInteger(value(totals.input)) },
          { title: "Output tokens", value: formatInteger(value(totals.output)) },
          { title: "Reasoning tokens", value: formatInteger(value(totals.reasoning)) },
          { title: "Cache read tokens", value: formatInteger(value(totals.cache_read)) },
          { title: "Cache write tokens", value: formatInteger(value(totals.cache_write)) },
          {
            title: "Recorded API cost",
            value: formatCost(value(totals.cost)),
            detail: "Provider cost recorded by OpenCode, not a raygent estimate",
          },
          { title: "Sessions", value: formatInteger(value(totals.sessions)) },
          { title: "Messages", value: formatInteger(value(totals.messages)) },
        ],
        series: dailyRows.map((row) => ({
          label: row.date ?? "Unknown",
          value: rowTokens(row),
        })),
        markdown: dailyMarkdown,
      },
      {
        id: "opencode-models",
        title: "Model usage",
        subtitle: `${modelMetrics.length} locally observed model${modelMetrics.length === 1 ? "" : "s"}`,
        availability: modelMetrics.length ? "available" : "limited",
        metrics: modelMetrics,
      },
      {
        id: "opencode-quota",
        title: "Provider quota",
        subtitle: "OpenCode does not expose a provider-neutral account quota",
        availability: "limited",
        metrics: [
          {
            title: "Current quota",
            value: "Provider-specific",
            detail: "Check the billing or limits page for the configured model provider",
          },
        ],
      },
    ],
  };
}

export async function collectOpenCodeUsage(
  preferences: Pick<Preferences, "opencodeExecutable">,
): Promise<AgentUsageReport> {
  const executable = await findOpenCodeExecutable(preferences.opencodeExecutable);
  return collectOpenCodeUsageFromExecutable(executable);
}
