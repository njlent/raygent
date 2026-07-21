import { formatCompact, type AgentUsageReport, type UsageMetric } from "./usage";
import { progressVisualKey, seriesVisualKey, type UsageVisuals } from "./usage-visual-types";

function clean(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

function relativeTime(timestamp: number, now: number): string {
  const delta = timestamp - now;
  const future = delta > 0;
  const seconds = Math.max(0, Math.round(Math.abs(delta) / 1_000));
  if (seconds < 60) return future ? "in less than a minute" : "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return future ? `in ${minutes}m` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours < 24) {
    const value = `${hours}h${remainingMinutes ? ` ${remainingMinutes}m` : ""}`;
    return future ? `in ${value}` : `${value} ago`;
  }
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  const value = `${days}d${remainingHours ? ` ${remainingHours}h` : ""}`;
  return future ? `in ${value}` : `${value} ago`;
}

function fallbackProgress(metric: UsageMetric): string {
  const remaining = Math.max(0, Math.min(100, metric.progress?.remainingPercent ?? 0));
  const filled = Math.round(remaining / 5);
  return `\`${"█".repeat(filled)}${"░".repeat(20 - filled)}\``;
}

function statTables(metrics: UsageMetric[]): string {
  const sections: string[] = [];
  for (let index = 0; index < metrics.length; index += 2) {
    const left = metrics[index];
    const right = metrics[index + 1];
    if (!right) {
      sections.push(
        [`| ${clean(left.title)} |`, "| --- |", `| **${clean(left.value)}** |`].join("\n"),
      );
      continue;
    }
    sections.push(
      [
        `| ${clean(left.title)} | ${clean(right.title)} |`,
        "| --- | --- |",
        `| **${clean(left.value)}** | **${clean(right.value)}** |`,
      ].join("\n"),
    );
  }
  return sections.join("\n\n");
}

function quotaMarkdown(
  report: AgentUsageReport,
  group: AgentUsageReport["groups"][number],
  visuals: UsageVisuals,
  now: number,
): string {
  const progressMetrics = group.metrics
    .map((metric, index) => ({ metric, index }))
    .filter(({ metric }) => metric.progress);
  const otherMetrics = group.metrics.filter((metric) => !metric.progress);
  const content: string[] = [`## ${group.title}`];

  if (!progressMetrics.length) content.push(group.subtitle);
  for (const { metric, index } of progressMetrics) {
    const progress = metric.progress!;
    const visual = visuals.progress[progressVisualKey(report.id, group.id, index)];
    const reset = progress.resetsAt
      ? `Resets ${relativeTime(progress.resetsAt * 1_000, now)}`
      : "Reset time not reported";
    content.push(
      `### ${metric.title}`,
      visual ?? fallbackProgress(metric),
      `**${Math.round(progress.remainingPercent)}% left** · ${Math.round(progress.usedPercent)}% used  \n${reset}`,
    );
  }
  if (otherMetrics.length) content.push(statTables(otherMetrics));
  return content.join("\n\n");
}

function seriesFallback(values: number[]): string {
  const blocks = "▁▂▃▄▅▆▇█";
  const points = values.slice(-14);
  const max = Math.max(...points, 1);
  return `\`${points.map((value) => blocks[Math.min(7, Math.round((value / max) * 7))]).join(" ")}\``;
}

function groupMarkdown(
  report: AgentUsageReport,
  group: AgentUsageReport["groups"][number],
  visuals: UsageVisuals,
): string {
  const content = [`## ${group.title}`, group.subtitle];
  if (group.id.endsWith("-models")) {
    content.push(
      ...group.metrics.map(
        (metric) =>
          `**${metric.title}**  \n${metric.value}${metric.detail ? ` · ${metric.detail}` : ""}`,
      ),
    );
  } else if (group.metrics.length) {
    content.push(statTables(group.metrics));
  }

  if (group.series?.length) {
    const recent = group.series.slice(-14);
    const visual = visuals.series[seriesVisualKey(report.id, group.id)];
    const peak = Math.max(...recent.map((point) => point.value));
    content.push(
      "### Recent activity",
      visual ?? seriesFallback(recent.map((point) => point.value)),
      `${recent[0].label} – ${recent.at(-1)!.label} · Peak **${formatCompact(peak)}**`,
    );
  }
  return content.filter(Boolean).join("\n\n");
}

export function usageDashboardMarkdown(
  report: AgentUsageReport,
  visuals: UsageVisuals,
  now = Date.now(),
): string {
  const quotaGroups = report.groups.filter((group) => group.id.endsWith("-quota"));
  const usageGroups = report.groups.filter((group) => !group.id.endsWith("-quota"));
  return [
    [
      `# ${report.title}`,
      `Updated ${relativeTime(report.updatedAt, now)} · ${report.subtitle}`,
    ].join("\n\n"),
    ...quotaGroups.map((group) => quotaMarkdown(report, group, visuals, now)),
    ...usageGroups.map((group) => groupMarkdown(report, group, visuals)),
  ].join("\n\n---\n\n");
}
