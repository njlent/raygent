export type UsageAvailability = "available" | "limited" | "unavailable";

export type UsageMetric = {
  title: string;
  value: string;
  detail?: string;
  progress?: {
    usedPercent: number;
    remainingPercent: number;
    resetsAt?: number | null;
  };
};

export type UsageSeriesPoint = {
  label: string;
  value: number;
};

export type UsageGroup = {
  id: string;
  title: string;
  subtitle: string;
  availability: UsageAvailability;
  metrics: UsageMetric[];
  series?: UsageSeriesPoint[];
  markdown?: string;
};

export type AgentUsageReport = {
  id: "codex" | "claude" | "opencode";
  title: string;
  subtitle: string;
  updatedAt: number;
  groups: UsageGroup[];
};

const integerFormatter = new Intl.NumberFormat();
const compactFormatter = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
const currencyFormatter = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatInteger(value: number): string {
  return integerFormatter.format(value);
}

export function formatCompact(value: number): string {
  return compactFormatter.format(value);
}

export function formatCost(value: number): string {
  return currencyFormatter.format(value);
}

export function formatCostCoverage(pricedTokens: number, totalTokens: number): string {
  if (!totalTokens) return "No token usage";
  const percent = Math.round((pricedTokens / totalTokens) * 100);
  return `${percent}% of tokens matched a public API price`;
}

export function formatPercent(value: number): string {
  return `${Math.round(value)}%`;
}

export function formatDateTime(seconds: number | null | undefined): string {
  if (!seconds) return "Not reported";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(seconds * 1_000));
}

export function formatDurationMinutes(minutes: number | null | undefined): string {
  if (!minutes) return "Unknown window";
  if (minutes % 10_080 === 0) {
    const weeks = minutes / 10_080;
    return `${weeks} week${weeks === 1 ? "" : "s"}`;
  }
  if (minutes % 1_440 === 0) {
    const days = minutes / 1_440;
    return `${days} day${days === 1 ? "" : "s"}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  return `${minutes} minutes`;
}

export function usageReportMarkdown(reports: AgentUsageReport[]): string {
  return [
    "# raygent usage",
    ...reports.flatMap((report) => [
      `## ${report.title}`,
      report.subtitle,
      ...report.groups.map((group) =>
        [
          `### ${group.title}`,
          group.subtitle,
          ...group.metrics.map(
            (metric) =>
              `- **${metric.title}:** ${metric.value}${metric.detail ? ` (${metric.detail})` : ""}`,
          ),
          group.markdown,
        ]
          .filter(Boolean)
          .join("\n\n"),
      ),
    ]),
  ].join("\n\n");
}
