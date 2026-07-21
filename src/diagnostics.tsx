import {
  Action,
  ActionPanel,
  Detail,
  Icon,
  getPreferenceValues,
  openExtensionPreferences,
} from "@raycast/api";
import { stat } from "node:fs/promises";
import { useEffect, useState } from "react";

import { hasEnabledAgents, isAgentSourceEnabled } from "./agents/preferences";
import { execExecutable, isWindows } from "./agents/platform";
import { claudeProjectsDir } from "./claude/history";
import { findClaudeExecutable } from "./claude/runner";
import {
  AppServerClient,
  desktopCodexLocation,
  findCodexExecutable,
  isDesktopCodexInstalled,
} from "./codex/app-server-client";
import { DESKTOP_SOCKET_PATH, DesktopIpcClient } from "./codex/desktop-ipc-client";
import type { Preferences } from "./codex/types";
import { findOpenCodeApp, findOpenCodeExecutable, openCodeDatabasePath } from "./opencode/runner";

type Check = { name: string; ok: boolean; detail: string };

async function executableCheck(name: string, path: string): Promise<Check> {
  try {
    const { stdout, stderr } = await execExecutable(path, ["--version"]);
    return { name, ok: true, detail: `${path}\n${(stdout || stderr).trim()}` };
  } catch (cause) {
    return { name, ok: false, detail: cause instanceof Error ? cause.message : String(cause) };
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
        name: "Enabled agents",
        ok: false,
        detail: "No agents are enabled in raygent's extension settings.",
      },
    ];
  }

  if (wantsCodex) {
    try {
      codexPath = await findCodexExecutable(preferences.codexExecutable);
      checks.push(await executableCheck("Codex executable", codexPath));
    } catch (cause) {
      checks.push({ name: "Codex executable", ok: false, detail: String(cause) });
    }
  }

  if (wantsCodexApp) {
    checks.push({
      name: "Codex desktop app",
      ok: isDesktopCodexInstalled(),
      detail: isDesktopCodexInstalled() ? desktopCodexLocation() : "Not found in default location",
    });
    if (isWindows) {
      checks.push({
        name: "Codex desktop IPC endpoint",
        ok: true,
        detail: `${DESKTOP_SOCKET_PATH}\nWindows named pipe; access is controlled by the operating system.`,
      });
    } else {
      try {
        const info = await stat(DESKTOP_SOCKET_PATH);
        const owned = !process.getuid || info.uid === process.getuid();
        checks.push({
          name: "Codex desktop IPC socket",
          ok: info.isSocket() && owned,
          detail: `${DESKTOP_SOCKET_PATH}\n${info.isSocket() ? "socket" : "not a socket"} · ${owned ? "owned by current user" : "ownership mismatch"}`,
        });
      } catch (cause) {
        checks.push({ name: "Codex desktop IPC socket", ok: false, detail: String(cause) });
      }
    }
    try {
      const client = await DesktopIpcClient.connect();
      client.dispose();
      checks.push({
        name: "Codex desktop IPC",
        ok: true,
        detail: "Initialize handshake succeeded",
      });
    } catch (cause) {
      checks.push({ name: "Codex desktop IPC", ok: false, detail: String(cause) });
    }
  }

  if (wantsCodex && codexPath) {
    try {
      const client = await AppServerClient.connect(preferences);
      client.dispose();
      checks.push({ name: "Codex app-server", ok: true, detail: "Initialize handshake succeeded" });
    } catch (cause) {
      checks.push({ name: "Codex app-server", ok: false, detail: String(cause) });
    }
  }

  if (isAgentSourceEnabled(preferences, "claude-code")) {
    try {
      const claudePath = await findClaudeExecutable(preferences.claudeExecutable);
      checks.push(await executableCheck("Claude Code executable", claudePath));
    } catch (cause) {
      checks.push({ name: "Claude Code executable", ok: false, detail: String(cause) });
    }
    try {
      const info = await stat(claudeProjectsDir());
      checks.push({
        name: "Claude history",
        ok: info.isDirectory(),
        detail: claudeProjectsDir(),
      });
    } catch (cause) {
      checks.push({ name: "Claude history", ok: false, detail: String(cause) });
    }
  }

  if (isAgentSourceEnabled(preferences, "opencode")) {
    try {
      openCodePath = await findOpenCodeExecutable(preferences.opencodeExecutable);
      checks.push(await executableCheck("OpenCode executable", openCodePath));
    } catch (cause) {
      checks.push({ name: "OpenCode executable", ok: false, detail: String(cause) });
    }
    const openCodeApp = await findOpenCodeApp();
    checks.push({
      name: "OpenCode desktop app",
      ok: Boolean(openCodeApp),
      detail: openCodeApp ?? "Not found in a standard install location",
    });
    if (openCodePath) {
      try {
        const path = await openCodeDatabasePath(preferences);
        const info = await stat(path);
        checks.push({ name: "OpenCode history", ok: info.isFile(), detail: path });
      } catch (cause) {
        checks.push({ name: "OpenCode history", ok: false, detail: String(cause) });
      }
    }
  }
  return checks;
}

function report(checks: Check[]): string {
  return [
    "# raygent diagnostics",
    ...checks.map((check) => `## ${check.ok ? "✓" : "✗"} ${check.name}\n\n${check.detail}`),
  ].join("\n\n");
}

export default function DiagnosticsCommand() {
  const preferences = getPreferenceValues<Preferences>();
  const [checks, setChecks] = useState<Check[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  async function refresh() {
    setIsLoading(true);
    setChecks(await runDiagnostics(preferences));
    setIsLoading(false);
  }

  useEffect(() => void refresh(), []);
  const markdown = report(checks);
  return (
    <Detail
      navigationTitle="raygent Diagnostics"
      isLoading={isLoading}
      markdown={markdown}
      actions={
        <ActionPanel>
          <Action title="Run Diagnostics Again" icon={Icon.ArrowClockwise} onAction={refresh} />
          <Action
            title="Open Extension Settings"
            icon={Icon.Gear}
            onAction={openExtensionPreferences}
          />
          <Action.CopyToClipboard title="Copy Diagnostic Report" content={markdown} />
        </ActionPanel>
      }
    />
  );
}
