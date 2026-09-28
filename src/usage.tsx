import {
  Action,
  ActionPanel,
  Icon,
  LaunchType,
  List,
  getPreferenceValues,
  launchCommand,
} from "@raycast/api";
import { useEffect, useMemo, useState } from "react";

import { isAgentSourceEnabled } from "./agents/preferences";
import { sourceIcon } from "./agents/source";
import { usageDashboardMarkdown } from "./agents/usage-dashboard";
import type { UsageVisuals } from "./agents/usage-visual-types";
import { createUsageVisuals } from "./agents/usage-visuals";
import { usageReportMarkdown, type AgentUsageReport } from "./agents/usage";
import { collectClaudeUsage } from "./claude/usage";
import { collectCodexUsage } from "./codex/usage";
import type { Preferences } from "./codex/types";
import { collectOpenCodeUsage } from "./opencode/usage";

const emptyVisuals = (): UsageVisuals => ({ progress: {}, series: {} });

function unavailableReport(
  id: AgentUsageReport["id"],
  title: string,
  cause: unknown,
): AgentUsageReport {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return {
    id,
    title,
    subtitle: detail,
    updatedAt: Date.now(),
    groups: [
      {
        id: `${id}-unavailable`,
        title: "Usage unavailable",
        subtitle: detail,
        availability: "unavailable",
        metrics: [{ title: "Issue", value: detail }],
      },
    ],
  };
}

function reportIcon(report: AgentUsageReport) {
  if (report.id === "claude") return sourceIcon("claude-code");
  if (report.id === "opencode") return sourceIcon("opencode");
  return sourceIcon("codex-app");
}

function reportSubtitle(report: AgentUsageReport): string {
  const metrics = report.groups.flatMap((group) => group.metrics);
  const quota = metrics.find((metric) => metric.progress)?.progress;
  const cost = metrics.find(
    (metric) => metric.title.includes("API cost") && metric.value.startsWith("$"),
  );
  return [
    quota ? `${Math.round(quota.remainingPercent)}% left` : undefined,
    cost ? `${cost.value} API cost` : undefined,
    report.subtitle,
  ]
    .filter(Boolean)
    .join(" · ");
}

export default function UsageCommand() {
  const preferences = getPreferenceValues<Preferences>();
  const [reports, setReports] = useState<AgentUsageReport[]>([]);
  const [visuals, setVisuals] = useState<UsageVisuals>(emptyVisuals);
  const [isLoading, setIsLoading] = useState(true);

  async function refresh() {
    setIsLoading(true);
    const loaders: Array<{
      id: AgentUsageReport["id"];
      title: string;
      load: () => Promise<AgentUsageReport>;
    }> = [];
    if (
      isAgentSourceEnabled(preferences, "codex-app") ||
      isAgentSourceEnabled(preferences, "codex-cli")
    ) {
      loaders.push({ id: "codex", title: "Codex", load: () => collectCodexUsage(preferences) });
    }
    if (isAgentSourceEnabled(preferences, "claude-code")) {
      loaders.push({ id: "claude", title: "Claude Code", load: collectClaudeUsage });
    }
    if (isAgentSourceEnabled(preferences, "opencode")) {
      loaders.push({
        id: "opencode",
        title: "OpenCode",
        load: () => collectOpenCodeUsage(preferences),
      });
    }
    const results = await Promise.allSettled(loaders.map((loader) => loader.load()));
    const nextReports = results.map((result, index) =>
      result.status === "fulfilled"
        ? result.value
        : unavailableReport(loaders[index].id, loaders[index].title, result.reason),
    );
    try {
      setVisuals(await createUsageVisuals(nextReports));
    } catch {
      // Text bars keep the dashboard useful if Raycast cannot write its support directory.
      setVisuals(emptyVisuals());
    }
    setReports(nextReports);
    setIsLoading(false);
  }

  useEffect(() => void refresh(), []);
  const markdown = useMemo(() => usageReportMarkdown(reports), [reports]);

  function actions() {
    return (
      <ActionPanel>
        <Action title="Refresh Usage" icon={Icon.ArrowClockwise} onAction={refresh} />
        <Action
          title="Open Raygent Diagnostics"
          icon={Icon.WrenchScrewdriver}
          onAction={() => launchCommand({ name: "diagnostics", type: LaunchType.UserInitiated })}
        />
        <Action.CopyToClipboard title="Copy Usage Report" content={markdown} />
      </ActionPanel>
    );
  }

  return (
    <List
      navigationTitle="raygent usage"
      searchBarPlaceholder="Choose an agent…"
      isLoading={isLoading}
      isShowingDetail
    >
      {reports.map((report) => (
        <List.Item
          key={report.id}
          id={report.id}
          title={report.title}
          subtitle={reportSubtitle(report)}
          icon={reportIcon(report)}
          keywords={report.groups.flatMap((group) => [
            group.title,
            group.subtitle,
            ...group.metrics.flatMap((metric) => [metric.title, metric.value, metric.detail ?? ""]),
          ])}
          detail={
            <List.Item.Detail
              markdown={usageDashboardMarkdown(report, visuals)}
              isLoading={isLoading}
            />
          }
          actions={actions()}
        />
      ))}
      {!isLoading && !reports.length ? (
        <List.EmptyView
          title="No agents enabled"
          description="Enable an agent in raygent settings to view usage."
          icon={Icon.Gauge}
        />
      ) : null}
    </List>
  );
}
