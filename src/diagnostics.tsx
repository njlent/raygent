import {
  Action,
  ActionPanel,
  Color,
  Icon,
  List,
  getPreferenceValues,
  openExtensionPreferences,
} from "@raycast/api";
import { stat } from "node:fs/promises";
import { useEffect, useMemo, useState } from "react";

import { hasEnabledAgents, isAgentSourceEnabled } from "./agents/preferences";
import { execExecutable, isWindows } from "./agents/platform";
import type { AgentUsageReport, UsageMetric } from "./agents/usage";
import { claudeProjectsDir } from "./claude/history";
import { findClaudeExecutable } from "./claude/runner";
import { collectClaudeUsage } from "./claude/usage";
import {
  AppServerClient,
  findCodexDesktopApp,
  findCodexExecutable,
} from "./codex/app-server-client";
import { DESKTOP_SOCKET_PATH, DesktopIpcClient } from "./codex/desktop-ipc-client";
import type { Preferences } from "./codex/types";
import { collectCodexUsage } from "./codex/usage";
import { findOpenCodeApp, findOpenCodeExecutable, openCodeDatabasePath } from "./opencode/runner";
import { collectOpenCodeUsage } from "./opencode/usage";

type DiagnosticGroup = "Configuration" | "Codex" | "Claude Code" | "OpenCode";

type Check = {
  group: DiagnosticGroup;
  name: string;
  ok: boolean;
  detail: string;
  location?: string;
  version?: string;
  revealPath?: string;
  warning?: boolean;
  metrics?: UsageMetric[];
  markdown?: string;
};

const GROUP_ORDER: DiagnosticGroup[] = ["Configuration", "Codex", "Claude Code", "OpenCode"];

function failure(group: DiagnosticGroup, name: string, cause: unknown): Check {
  return {
    group,
    name,
    ok: false,
    detail: cause instanceof Error ? cause.message : String(cause),
  };
}

async function executableCheck(group: DiagnosticGroup, name: string, path: string): Promise<Check> {
  try {
    const { stdout, stderr } = await execExecutable(path, ["--version"]);
    return {
      group,
      name,
      ok: true,
      detail: "Executable found and version command succeeded.",
      location: path,
      revealPath: path,
      version: (stdout || stderr).trim() || "Version not reported",
    };
  } catch (cause) {
    return failure(group, name, cause);
  }
}

async function runDiagnostics(preferences: Preferences): Promise<Check[]> {
  const checks: Check[] = [];
  let codexPath: string | undefined;
  let openCodePath: string | undefined;
  const wantsCodexApp = isAgentSourceEnabled(preferences, "codex-app");
  const wantsCodex = wantsCodexApp || isAgentSourceEnabled(preferences, "codex-cli");

  if (!hasEnabledAgents(preferences)) {
    return [
      {
        group: "Configuration",
        name: "Enabled agents",
        ok: false,
        detail: "No agents are enabled in raygent's extension settings.",
      },
    ];
  }

  if (wantsCodex) {
    try {
      codexPath = await findCodexExecutable(preferences.codexExecutable);
      checks.push(await executableCheck("Codex", "Runtime", codexPath));
    } catch (cause) {
      checks.push(failure("Codex", "Runtime", cause));
    }
  }

  if (wantsCodexApp) {
    const desktopLocation = await findCodexDesktopApp();
    const desktopCheck: Check = {
      group: "Codex",
      name: "Desktop app",
      ok: Boolean(desktopLocation),
      detail: desktopLocation
        ? isWindows && desktopLocation.includes("\\WindowsApps\\")
          ? "Codex was found through its installed Windows app package."
          : "Codex was found in a standard install location."
        : "The install location could not be found.",
      location: desktopLocation,
      revealPath:
        isWindows && desktopLocation?.includes("\\WindowsApps\\") ? undefined : desktopLocation,
    };
    checks.push(desktopCheck);
    if (isWindows) {
      checks.push({
        group: "Codex",
        name: "Desktop IPC endpoint",
        ok: true,
        detail: "The named pipe is protected by the operating system.",
        location: DESKTOP_SOCKET_PATH,
      });
    } else {
      try {
        const info = await stat(DESKTOP_SOCKET_PATH);
        const owned = !process.getuid || info.uid === process.getuid();
        checks.push({
          group: "Codex",
          name: "Desktop IPC socket",
          ok: info.isSocket() && owned,
          detail: info.isSocket()
            ? owned
              ? "Socket is valid and owned by the current user."
              : "Socket ownership does not match the current user."
            : "The IPC path is not a socket.",
          location: DESKTOP_SOCKET_PATH,
          revealPath: info.isSocket() ? DESKTOP_SOCKET_PATH : undefined,
        });
      } catch (cause) {
        checks.push(failure("Codex", "Desktop IPC socket", cause));
      }
    }
    try {
      const client = await DesktopIpcClient.connect();
      client.dispose();
      if (!desktopCheck.ok) {
        desktopCheck.ok = true;
        desktopCheck.detail =
          "Codex responded through desktop IPC, but Windows did not expose its package location.";
      }
      checks.push({
        group: "Codex",
        name: "Desktop IPC handshake",
        ok: true,
        detail: "Initialize handshake succeeded.",
      });
    } catch (cause) {
      checks.push(failure("Codex", "Desktop IPC handshake", cause));
    }
  }

  if (wantsCodex && codexPath) {
    try {
      const client = await AppServerClient.connect(preferences);
      client.dispose();
      checks.push({
        group: "Codex",
        name: "App-server handshake",
        ok: true,
        detail: "Initialize handshake succeeded.",
      });
    } catch (cause) {
      checks.push(failure("Codex", "App-server handshake", cause));
    }
  }

  if (isAgentSourceEnabled(preferences, "claude-code")) {
    try {
      const claudePath = await findClaudeExecutable(preferences.claudeExecutable);
      checks.push(await executableCheck("Claude Code", "Executable", claudePath));
    } catch (cause) {
      checks.push(failure("Claude Code", "Executable", cause));
    }
    try {
      const path = claudeProjectsDir();
      const info = await stat(path);
      checks.push({
        group: "Claude Code",
        name: "History directory",
        ok: info.isDirectory(),
        detail: info.isDirectory()
          ? "Local session history is available."
          : "The history path is not a directory.",
        location: path,
        revealPath: info.isDirectory() ? path : undefined,
      });
    } catch (cause) {
      checks.push(failure("Claude Code", "History directory", cause));
    }
  }

  if (isAgentSourceEnabled(preferences, "opencode")) {
    try {
      openCodePath = await findOpenCodeExecutable(preferences.opencodeExecutable);
      checks.push(await executableCheck("OpenCode", "Executable", openCodePath));
    } catch (cause) {
      checks.push(failure("OpenCode", "Executable", cause));
    }
    const openCodeApp = await findOpenCodeApp();
    checks.push({
      group: "OpenCode",
      name: "Desktop app",
      ok: Boolean(openCodeApp),
      detail: openCodeApp
        ? "OpenCode was found in a standard install location."
        : "Not found in a standard install location.",
      location: openCodeApp,
      revealPath: openCodeApp,
    });
    if (openCodePath) {
      try {
        const path = await openCodeDatabasePath(preferences);
        const info = await stat(path);
        checks.push({
          group: "OpenCode",
          name: "History database",
          ok: info.isFile(),
          detail: info.isFile()
            ? "The local session database is available."
            : "The history path is not a file.",
          location: path,
          revealPath: info.isFile() ? path : undefined,
        });
      } catch (cause) {
        checks.push(failure("OpenCode", "History database", cause));
      }
    }
  }

  const usageLoaders: Array<{
    group: Exclude<DiagnosticGroup, "Configuration">;
    load: () => Promise<AgentUsageReport>;
  }> = [];
  if (wantsCodex) {
    usageLoaders.push({ group: "Codex", load: () => collectCodexUsage(preferences) });
  }
  if (isAgentSourceEnabled(preferences, "claude-code")) {
    usageLoaders.push({
      group: "Claude Code",
      load: collectClaudeUsage,
    });
  }
  if (isAgentSourceEnabled(preferences, "opencode")) {
    usageLoaders.push({
      group: "OpenCode",
      load: () => collectOpenCodeUsage(preferences),
    });
  }
  const usageResults = await Promise.allSettled(usageLoaders.map((loader) => loader.load()));
  usageResults.forEach((result, index) => {
    const group = usageLoaders[index].group;
    if (result.status === "rejected") {
      checks.push(failure(group, "Usage and quota", result.reason));
      return;
    }
    for (const usageGroup of result.value.groups) {
      checks.push({
        group,
        name: usageGroup.title,
        ok: usageGroup.availability !== "unavailable",
        warning: usageGroup.availability === "limited",
        detail: usageGroup.subtitle,
        metrics: usageGroup.metrics,
        markdown: usageGroup.markdown,
      });
    }
  });
  return checks;
}

function report(checks: Check[]): string {
  return [
    "# raygent diagnostics",
    ...checks.map(
      (check) =>
        `## ${check.ok ? "✓" : "✗"} ${check.group} · ${check.name}\n\n${[
          check.detail,
          check.location ? `Location: ${check.location}` : undefined,
          check.version ? `Version: ${check.version}` : undefined,
          ...(check.metrics ?? []).map(
            (metric) =>
              `${metric.title}: ${metric.value}${metric.detail ? ` (${metric.detail})` : ""}`,
          ),
          check.markdown,
        ]
          .filter(Boolean)
          .join("\n")}`,
    ),
  ].join("\n\n");
}

function checkMarkdown(check: Check): string {
  const intro = check.ok
    ? check.warning
      ? `raygent loaded the values available from ${check.group}, with the limitation described below.`
      : `raygent loaded this ${check.group} integration successfully.`
    : `raygent could not verify this ${check.group} integration. Review the diagnostic details below.`;
  return [`# ${check.name}`, intro, check.markdown].filter(Boolean).join("\n\n");
}

function CheckDetail(props: { check: Check }) {
  const check = props.check;
  const warning = check.ok && check.warning;
  return (
    <List.Item.Detail
      markdown={checkMarkdown(check)}
      metadata={
        <List.Item.Detail.Metadata>
          <List.Item.Detail.Metadata.TagList title="Status">
            <List.Item.Detail.Metadata.TagList.Item
              text={warning ? "Limited" : check.ok ? "Ready" : "Needs attention"}
              color={warning ? Color.Yellow : check.ok ? Color.Green : Color.Red}
            />
          </List.Item.Detail.Metadata.TagList>
          <List.Item.Detail.Metadata.Separator />
          <List.Item.Detail.Metadata.Label title="Integration" text={check.group} />
          {check.location ? (
            <List.Item.Detail.Metadata.Label
              title="Location"
              text={check.location}
              icon={Icon.Folder}
            />
          ) : null}
          {check.version ? (
            <List.Item.Detail.Metadata.Label
              title="Version"
              text={check.version}
              icon={Icon.Info}
            />
          ) : null}
          <List.Item.Detail.Metadata.Separator />
          <List.Item.Detail.Metadata.Label
            title={check.ok ? "Result" : "Issue"}
            text={check.detail}
            icon={warning ? Icon.Info : check.ok ? Icon.CheckCircle : Icon.ExclamationMark}
          />
          {check.metrics?.length ? <List.Item.Detail.Metadata.Separator /> : null}
          {check.metrics?.map((metric, index) => (
            <List.Item.Detail.Metadata.Label
              key={`${metric.title}:${index}`}
              title={metric.title}
              text={metric.detail ? `${metric.value} · ${metric.detail}` : metric.value}
            />
          ))}
        </List.Item.Detail.Metadata>
      }
    />
  );
}

function OverviewDetail(props: { checks: Check[]; isLoading: boolean }) {
  const passed = props.checks.filter((check) => check.ok).length;
  const failed = props.checks.length - passed;
  const warnings = props.checks.filter((check) => check.warning).length;
  const waiting = props.isLoading && props.checks.length === 0;
  return (
    <List.Item.Detail
      markdown={
        waiting
          ? "# Running diagnostics…\n\nChecking each enabled agent integration."
          : failed
            ? `# ${failed} ${failed === 1 ? "issue" : "issues"} found\n\nSelect a failed check to see what raygent could not verify.`
            : warnings
              ? `# All checks passed with ${warnings} ${warnings === 1 ? "limitation" : "limitations"}\n\nAll available usage and integration values were loaded.`
              : "# All checks passed\n\nEvery enabled agent integration is ready."
      }
      metadata={
        <List.Item.Detail.Metadata>
          <List.Item.Detail.Metadata.TagList title="Overall status">
            <List.Item.Detail.Metadata.TagList.Item
              text={
                waiting ? "Checking" : failed ? "Needs attention" : warnings ? "Limited" : "Ready"
              }
              color={
                waiting ? Color.Blue : failed ? Color.Red : warnings ? Color.Yellow : Color.Green
              }
            />
          </List.Item.Detail.Metadata.TagList>
          {!waiting ? (
            <>
              <List.Item.Detail.Metadata.Separator />
              <List.Item.Detail.Metadata.Label
                title="Passed"
                text={String(passed)}
                icon={Icon.CheckCircle}
              />
              <List.Item.Detail.Metadata.Label
                title="Issues"
                text={String(failed)}
                icon={failed ? Icon.ExclamationMark : Icon.Circle}
              />
              <List.Item.Detail.Metadata.Label
                title="Limitations"
                text={String(warnings)}
                icon={warnings ? Icon.Info : Icon.Circle}
              />
              <List.Item.Detail.Metadata.Label
                title="Total checks"
                text={String(props.checks.length)}
              />
            </>
          ) : null}
        </List.Item.Detail.Metadata>
      }
    />
  );
}

export default function DiagnosticsCommand() {
  const preferences = getPreferenceValues<Preferences>();
  const [checks, setChecks] = useState<Check[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  async function refresh() {
    setIsLoading(true);
    try {
      setChecks(await runDiagnostics(preferences));
    } catch (cause) {
      setChecks([failure("Configuration", "Diagnostics", cause)]);
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => void refresh(), []);
  const markdown = useMemo(() => report(checks), [checks]);
  const failed = checks.filter((check) => !check.ok).length;
  const passed = checks.length - failed;
  const warnings = checks.filter((check) => check.warning).length;
  const waiting = isLoading && checks.length === 0;

  function actions(check?: Check) {
    return (
      <ActionPanel>
        <Action title="Run Diagnostics Again" icon={Icon.ArrowClockwise} onAction={refresh} />
        {check?.revealPath ? (
          <Action.ShowInFinder
            title={isWindows ? "Show in File Explorer" : "Show in Finder"}
            path={check.revealPath}
          />
        ) : null}
        <Action
          title="Open Extension Settings"
          icon={Icon.Gear}
          onAction={openExtensionPreferences}
        />
        <Action.CopyToClipboard title="Copy Diagnostic Report" content={markdown} />
      </ActionPanel>
    );
  }

  return (
    <List
      navigationTitle="raygent Diagnostics"
      searchBarPlaceholder="Filter diagnostic checks…"
      isLoading={isLoading}
      isShowingDetail
    >
      <List.Section
        title="Overview"
        subtitle={
          waiting ? "Checking enabled integrations" : `${passed} of ${checks.length} checks passed`
        }
      >
        <List.Item
          id="diagnostics-overview"
          title={
            waiting
              ? "Running diagnostics…"
              : failed
                ? `${failed} ${failed === 1 ? "issue" : "issues"} found`
                : warnings
                  ? `Ready with ${warnings} ${warnings === 1 ? "limitation" : "limitations"}`
                  : "All checks passed"
          }
          subtitle={
            waiting
              ? "Checking enabled agent integrations"
              : failed
                ? "Review the checks that need attention"
                : warnings
                  ? "Available values loaded; review provider limitations"
                  : "Enabled agents are ready"
          }
          icon={{
            source: waiting
              ? Icon.CircleProgress
              : failed
                ? Icon.ExclamationMark
                : warnings
                  ? Icon.Info
                  : Icon.CheckCircle,
            tintColor: waiting
              ? Color.Blue
              : failed
                ? Color.Red
                : warnings
                  ? Color.Yellow
                  : Color.Green,
          }}
          accessories={[
            {
              tag: {
                value: waiting
                  ? "Checking"
                  : failed
                    ? "Needs attention"
                    : warnings
                      ? "Limited"
                      : "Ready",
                color: waiting
                  ? Color.Blue
                  : failed
                    ? Color.Red
                    : warnings
                      ? Color.Yellow
                      : Color.Green,
              },
            },
          ]}
          detail={<OverviewDetail checks={checks} isLoading={isLoading} />}
          actions={actions()}
        />
      </List.Section>
      {GROUP_ORDER.map((group) => {
        const groupChecks = checks.filter((check) => check.group === group);
        if (!groupChecks.length) return null;
        const groupPassed = groupChecks.filter((check) => check.ok).length;
        return (
          <List.Section
            key={group}
            title={group}
            subtitle={`${groupPassed} of ${groupChecks.length} ready`}
          >
            {groupChecks.map((check) => (
              <List.Item
                key={`${group}:${check.name}`}
                id={`${group}:${check.name}`}
                title={check.name}
                subtitle={check.version ?? check.location ?? check.detail}
                keywords={[
                  check.group,
                  check.detail,
                  check.location ?? "",
                  check.version ?? "",
                  ...(check.metrics ?? []).flatMap((metric) => [
                    metric.title,
                    metric.value,
                    metric.detail ?? "",
                  ]),
                ]}
                icon={{
                  source: check.warning
                    ? Icon.Info
                    : check.ok
                      ? Icon.CheckCircle
                      : Icon.XMarkCircle,
                  tintColor: check.warning ? Color.Yellow : check.ok ? Color.Green : Color.Red,
                }}
                accessories={[
                  {
                    tag: {
                      value: check.warning ? "Limited" : check.ok ? "Ready" : "Issue",
                      color: check.warning ? Color.Yellow : check.ok ? Color.Green : Color.Red,
                    },
                  },
                ]}
                detail={<CheckDetail check={check} />}
                actions={actions(check)}
              />
            ))}
          </List.Section>
        );
      })}
    </List>
  );
}
