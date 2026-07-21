import type { Preferences } from "./types";
import {
  AppServerClient,
  type CodexAccountUsageResponse,
  type CodexRateLimitSnapshot,
  type CodexRateLimitsResponse,
} from "./app-server-client";
import {
  formatCompact,
  formatDateTime,
  formatDurationMinutes,
  formatInteger,
  formatPercent,
  type AgentUsageReport,
  type UsageMetric,
} from "../agents/usage";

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
  const client = await AppServerClient.connect(preferences);
  try {
    return await codexUsageReportFromClient(client);
  } finally {
    client.dispose();
  }
}
