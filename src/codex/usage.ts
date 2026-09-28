import type { Preferences } from "./types";
import {
  AppServerClient,
  type CodexAccountUsageResponse,
  type CodexRateLimitSnapshot,
  type CodexRateLimitsResponse,
} from "./app-server-client";
import { API_PRICING_CHECKED_ON } from "../agents/pricing";
import {
  formatCompact,
  formatCost,
  formatCostCoverage,
  formatDateTime,
  formatDurationMinutes,
  formatInteger,
  formatPercent,
  type AgentUsageReport,
  type UsageMetric,
} from "../agents/usage";
import { collectCodexLocalUsage, type CodexLocalUsageSummary } from "./local-usage";

function quotaMetrics(snapshot: CodexRateLimitSnapshot, fallbackName: string): UsageMetric[] {
  const name = snapshot.limitName || snapshot.limitId || fallbackName;
  const metrics: UsageMetric[] = [];
  for (const [index, window] of [snapshot.primary, snapshot.secondary].entries()) {
    if (!window) continue;
    const windowName = formatDurationMinutes(window.windowDurationMins);
    metrics.push({
      title: `${name} · ${windowName}`,
      value: `${formatPercent(window.usedPercent)} used · ${formatPercent(100 - window.usedPercent)} remaining`,
      detail: `Resets ${formatDateTime(window.resetsAt)}${index === 0 ? " · Primary window" : " · Secondary window"}`,
      progress: {
        usedPercent: window.usedPercent,
        remainingPercent: 100 - window.usedPercent,
        resetsAt: window.resetsAt,
      },
    });
  }
  if (snapshot.planType) metrics.push({ title: `${name} plan`, value: snapshot.planType });
  if (snapshot.rateLimitReachedType) {
    metrics.push({ title: `${name} limit state`, value: snapshot.rateLimitReachedType });
  }
  if (snapshot.credits) {
    metrics.push({
      title: `${name} credits`,
      value: snapshot.credits.unlimited
        ? "Unlimited"
        : (snapshot.credits.balance ?? (snapshot.credits.hasCredits ? "Available" : "None")),
      detail: snapshot.credits.hasCredits ? "Credits available" : "No credits available",
    });
  }
  if (snapshot.individualLimit) {
    metrics.push({
      title: `${name} individual limit`,
      value: `${snapshot.individualLimit.used} of ${snapshot.individualLimit.limit} used`,
      detail: `${formatPercent(snapshot.individualLimit.remainingPercent)} remaining · resets ${formatDateTime(snapshot.individualLimit.resetsAt)}`,
      progress: {
        usedPercent: 100 - snapshot.individualLimit.remainingPercent,
        remainingPercent: snapshot.individualLimit.remainingPercent,
        resetsAt: snapshot.individualLimit.resetsAt,
      },
    });
  }
  return metrics;
}

function rateLimitMetrics(response: CodexRateLimitsResponse): UsageMetric[] {
  const snapshots = response.rateLimitsByLimitId
    ? Object.entries(response.rateLimitsByLimitId)
    : [[response.rateLimits.limitId || "codex", response.rateLimits] as const];
  const metrics = snapshots.flatMap(([id, snapshot]) => quotaMetrics(snapshot, id));
  if (response.rateLimitResetCredits) {
    metrics.push({
      title: "Earned quota resets",
      value: formatInteger(response.rateLimitResetCredits.availableCount),
      detail: "Available full rate-limit resets",
    });
  }
  return metrics;
}

function activityMarkdown(response: CodexAccountUsageResponse): string | undefined {
  if (!response.dailyUsageBuckets?.length) return undefined;
  return [
    "#### Daily token activity",
    "| Date | Tokens |",
    "| --- | ---: |",
    ...response.dailyUsageBuckets.map(
      (bucket) => `| ${bucket.startDate} | ${formatInteger(bucket.tokens)} |`,
    ),
  ].join("\n");
}

function localUsageGroups(summary: CodexLocalUsageSummary): AgentUsageReport["groups"] {
  const totalTokens = summary.inputTokens + summary.outputTokens;
  const days = Object.entries(summary.daily).sort(([left], [right]) => left.localeCompare(right));
  const dailyMarkdown = days.length
    ? [
        "#### Daily local usage",
        "| Date | Tokens | API cost estimate |",
        "| --- | ---: | ---: |",
        ...days.map(
          ([date, usage]) =>
            `| ${date} | ${formatInteger(usage.inputTokens + usage.outputTokens)} | ${usage.pricedTokens ? formatCost(usage.estimatedCost) : "Unavailable"} |`,
        ),
      ].join("\n")
    : undefined;
  const modelMetrics = Object.entries(summary.models)
    .sort(([, left], [, right]) => right.estimatedCost - left.estimatedCost)
    .map(([model, usage]) => {
      const tokens = usage.inputTokens + usage.outputTokens;
      return {
        title: model,
        value: `${formatInteger(tokens)} tokens · ${usage.pricedTokens ? `${formatCost(usage.estimatedCost)} est.` : "Cost unavailable"}`,
        detail: `${formatInteger(usage.inputTokens)} input · ${formatInteger(usage.cachedInputTokens)} cached input · ${formatInteger(usage.cacheWriteInputTokens)} cache write · ${formatInteger(usage.outputTokens)} output · ${formatCostCoverage(usage.pricedTokens, tokens)}`,
      };
    });
  return [
    {
      id: "codex-local-usage",
      title: "Local usage",
      subtitle: "Deduplicated token usage from local Codex App and CLI histories",
      availability: summary.sessions ? "available" : "limited",
      metrics: [
        {
          title: "Total tokens",
          value: formatInteger(totalTokens),
          detail: formatCompact(totalTokens),
        },
        { title: "Input tokens", value: formatInteger(summary.inputTokens) },
        { title: "Cached input tokens", value: formatInteger(summary.cachedInputTokens) },
        { title: "Cache write tokens", value: formatInteger(summary.cacheWriteInputTokens) },
        { title: "Output tokens", value: formatInteger(summary.outputTokens) },
        {
          title: "Estimated API cost",
          value: summary.pricedTokens ? formatCost(summary.estimatedCost) : "Unavailable",
          detail: `${formatCostCoverage(summary.pricedTokens, totalTokens)} · Standard OpenAI API prices checked ${API_PRICING_CHECKED_ON}; not billed spend`,
        },
        { title: "Sessions", value: formatInteger(summary.sessions) },
        { title: "API requests", value: formatInteger(summary.requests) },
      ],
      series: days.map(([label, usage]) => ({
        label,
        value: usage.inputTokens + usage.outputTokens,
      })),
      markdown: dailyMarkdown,
    },
    {
      id: "codex-models",
      title: "Model usage",
      subtitle: `${modelMetrics.length} locally observed model${modelMetrics.length === 1 ? "" : "s"}`,
      availability: modelMetrics.length ? "available" : "limited",
      metrics: modelMetrics,
    },
  ];
}

export async function codexUsageReportFromClient(
  client: AppServerClient,
): Promise<AgentUsageReport> {
  const [limitsResult, activityResult] = await Promise.allSettled([
    client.readAccountRateLimits(),
    client.readAccountUsage(),
  ]);
  if (limitsResult.status === "rejected" && activityResult.status === "rejected") {
    throw new Error(
      `Codex usage unavailable: ${limitsResult.reason instanceof Error ? limitsResult.reason.message : String(limitsResult.reason)}`,
    );
  }

  const groups: AgentUsageReport["groups"] = [];
  if (limitsResult.status === "fulfilled") {
    const metrics = rateLimitMetrics(limitsResult.value);
    groups.push({
      id: "codex-quota",
      title: "Account quota",
      subtitle: metrics.length
        ? "Live ChatGPT quota windows, balances, and resets"
        : "Codex did not report an account quota",
      availability: metrics.length ? "available" : "limited",
      metrics,
    });
  } else {
    groups.push({
      id: "codex-quota",
      title: "Account quota",
      subtitle:
        limitsResult.reason instanceof Error
          ? limitsResult.reason.message
          : String(limitsResult.reason),
      availability: "unavailable",
      metrics: [],
    });
  }

  if (activityResult.status === "fulfilled") {
    const summary = activityResult.value.summary;
    const metrics: UsageMetric[] = [
      ...(summary.lifetimeTokens !== null && summary.lifetimeTokens !== undefined
        ? [
            {
              title: "Lifetime tokens",
              value: formatInteger(summary.lifetimeTokens),
              detail: formatCompact(summary.lifetimeTokens),
            },
          ]
        : []),
      ...(summary.peakDailyTokens !== null && summary.peakDailyTokens !== undefined
        ? [{ title: "Peak daily tokens", value: formatInteger(summary.peakDailyTokens) }]
        : []),
      ...(summary.currentStreakDays !== null && summary.currentStreakDays !== undefined
        ? [{ title: "Current streak", value: `${summary.currentStreakDays} days` }]
        : []),
      ...(summary.longestStreakDays !== null && summary.longestStreakDays !== undefined
        ? [{ title: "Longest streak", value: `${summary.longestStreakDays} days` }]
        : []),
      ...(summary.longestRunningTurnSec !== null && summary.longestRunningTurnSec !== undefined
        ? [
            {
              title: "Longest running turn",
              value: `${Math.round(summary.longestRunningTurnSec / 60)} minutes`,
            },
          ]
        : []),
      {
        title: "Active days",
        value: formatInteger(activityResult.value.dailyUsageBuckets?.length ?? 0),
      },
    ];
    groups.push({
      id: "codex-activity",
      title: "Account usage",
      subtitle: "ChatGPT account token activity reported by Codex",
      availability: "available",
      metrics,
      series: activityResult.value.dailyUsageBuckets?.map((bucket) => ({
        label: bucket.startDate,
        value: bucket.tokens,
      })),
      markdown: activityMarkdown(activityResult.value),
    });
  } else {
    groups.push({
      id: "codex-activity",
      title: "Account usage",
      subtitle:
        activityResult.reason instanceof Error
          ? activityResult.reason.message
          : String(activityResult.reason),
      availability: "unavailable",
      metrics: [],
    });
  }

  return {
    id: "codex",
    title: "Codex",
    subtitle: "Codex App and CLI share this account-level view",
    updatedAt: Date.now(),
    groups,
  };
}

export async function collectCodexUsage(
  preferences: Pick<Preferences, "codexExecutable">,
): Promise<AgentUsageReport> {
  const accountReport = async () => {
    const client = await AppServerClient.connect(preferences);
    try {
      return await codexUsageReportFromClient(client);
    } finally {
      client.dispose();
    }
  };
  const [accountResult, localResult] = await Promise.allSettled([
    accountReport(),
    collectCodexLocalUsage(),
  ]);
  if (accountResult.status === "rejected" && localResult.status === "rejected") {
    throw accountResult.reason;
  }
  const report: AgentUsageReport =
    accountResult.status === "fulfilled"
      ? accountResult.value
      : {
          id: "codex",
          title: "Codex",
          subtitle: "Local Codex App and CLI usage",
          updatedAt: Date.now(),
          groups: [
            {
              id: "codex-quota",
              title: "Account quota",
              subtitle:
                accountResult.reason instanceof Error
                  ? accountResult.reason.message
                  : String(accountResult.reason),
              availability: "unavailable",
              metrics: [],
            },
          ],
        };
  if (localResult.status === "fulfilled") {
    report.groups.push(...localUsageGroups(localResult.value));
    report.updatedAt = Math.max(report.updatedAt, localResult.value.updatedAt);
  } else {
    report.groups.push({
      id: "codex-local-usage",
      title: "Local usage",
      subtitle:
        localResult.reason instanceof Error
          ? localResult.reason.message
          : String(localResult.reason),
      availability: "unavailable",
      metrics: [],
    });
  }
  return report;
}
