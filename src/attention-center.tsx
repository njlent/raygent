import {
  Icon,
  LaunchType,
  LocalStorage,
  MenuBarExtra,
  Toast,
  getPreferenceValues,
  launchCommand,
  open,
  showToast,
} from "@raycast/api";
import { useEffect, useState } from "react";

import { codexThreadSource, sourceIcon, sourceLabel, type AgentSource } from "./agents/source";
import { AppServerClient } from "./codex/app-server-client";
import { presentStatus, threadTitle } from "./codex/presentation";
import type { CodexThread, Preferences, ThreadStatus } from "./codex/types";
import { loadClaudeThreads } from "./claude/history";
import { resumeCodexInTerminal } from "./codex/controller";
import { resumeClaudeInTerminal } from "./claude/runner";

const STATUS_STORAGE_KEY = "attention-center-statuses-v1";

type AttentionEntry = {
  key: string;
  id: string;
  title: string;
  source: AgentSource;
  status: ThreadStatus;
  codex?: CodexThread;
  claude?: Awaited<ReturnType<typeof loadClaudeThreads>>[number];
};

function statusKey(status: ThreadStatus): string {
  if (status.type !== "active") return status.type;
  return status.activeFlags.length ? `active:${status.activeFlags.join(",")}` : "active";
}

function needsAttention(status: ThreadStatus): boolean {
  return status.type === "active" && status.activeFlags.length > 0;
}

async function notifyTransitions(entries: AttentionEntry[]): Promise<void> {
  const previousValue = await LocalStorage.getItem<string>(STATUS_STORAGE_KEY);
  let previous: Record<string, string> | undefined;
  try {
    previous = previousValue ? (JSON.parse(previousValue) as Record<string, string>) : undefined;
  } catch {
    previous = undefined;
  }
  const current = Object.fromEntries(entries.map((entry) => [entry.key, statusKey(entry.status)]));
  await LocalStorage.setItem(STATUS_STORAGE_KEY, JSON.stringify(current));
  if (!previous) return;

  const attention = entries.filter(
    (entry) => needsAttention(entry.status) && previous[entry.key] !== current[entry.key],
  );
  const failed = entries.filter(
    (entry) => entry.status.type === "systemError" && previous[entry.key] !== "systemError",
  );
  const completed = entries.filter(
    (entry) => previous[entry.key]?.startsWith("active") && entry.status.type === "idle",
  );
  if (attention.length) {
    await showToast({
      style: Toast.Style.Failure,
      title: `${attention.length} agent task${attention.length === 1 ? " needs" : "s need"} attention`,
      message: attention
        .slice(0, 3)
        .map((entry) => entry.title)
        .join(" · "),
    });
  } else if (failed.length) {
    await showToast({
      style: Toast.Style.Failure,
      title: `${failed.length} agent task${failed.length === 1 ? " failed" : "s failed"}`,
      message: failed
        .slice(0, 3)
        .map((entry) => entry.title)
        .join(" · "),
    });
  } else if (completed.length) {
    await showToast({
      style: Toast.Style.Success,
      title: `${completed.length} agent task${completed.length === 1 ? " completed" : "s completed"}`,
      message: completed
        .slice(0, 3)
        .map((entry) => entry.title)
        .join(" · "),
    });
  }
}

export default function AttentionCenterCommand() {
  const preferences = getPreferenceValues<Preferences>();
  const enabled = preferences.attentionCenter !== false;
  const [entries, setEntries] = useState<AttentionEntry[]>([]);
  const [error, setError] = useState<string>();
  const [isLoading, setIsLoading] = useState(enabled);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let refreshing = false;

    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const [codexResult, claudeResult] = await Promise.allSettled([
          AppServerClient.connect(preferences).then(async (client) => {
            try {
              return await client.listThreads(
                Number(preferences.threadLimit || 50),
                false,
                undefined,
                false,
              );
            } finally {
              client.dispose();
            }
          }),
          loadClaudeThreads(Number(preferences.threadLimit || 50)),
        ]);
        if (!active) return;
        const codex = codexResult.status === "fulfilled" ? codexResult.value : [];
        const claude = claudeResult.status === "fulfilled" ? claudeResult.value : [];
        const failures = [
          codexResult.status === "rejected" ? `Codex: ${String(codexResult.reason)}` : null,
          claudeResult.status === "rejected" ? `Claude: ${String(claudeResult.reason)}` : null,
        ].filter(Boolean);
        const next: AttentionEntry[] = [
          ...codex.map((thread) => ({
            key: `codex:${thread.id}`,
            id: thread.id,
            title: threadTitle(thread),
            source: codexThreadSource(thread),
            status: thread.status,
            codex: thread,
          })),
          ...claude.map((thread) => ({
            key: `claude:${thread.id}`,
            id: thread.id,
            title: thread.title,
            source: "claude-code" as const,
            status: thread.status,
            claude: thread,
          })),
        ];
        setEntries(next);
        setError(failures.length ? failures.join(" · ") : undefined);
        if (preferences.attentionNotifications !== false) {
          await notifyTransitions(next).catch(() => undefined);
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        refreshing = false;
        if (active) setIsLoading(false);
      }
    };

    void refresh();
    const timer = setInterval(() => void refresh(), 5_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [enabled, preferences.attentionNotifications, preferences.threadLimit]);

  if (!enabled) return null;
  const attention = entries.filter((entry) => needsAttention(entry.status));

  async function openEntry(entry: AttentionEntry) {
    if (entry.source === "codex-app") await open(`codex://threads/${entry.id}`);
    else if (entry.codex) await resumeCodexInTerminal(entry.codex, preferences);
    else if (entry.claude) await resumeClaudeInTerminal(entry.claude, preferences);
  }

  return (
    <MenuBarExtra
      icon={attention.length ? Icon.ExclamationMark : "icon_prism-big.png"}
      title={attention.length ? String(attention.length) : undefined}
      tooltip="Agent Attention Center"
      isLoading={isLoading}
    >
      {attention.length ? (
        attention.map((entry) => {
          const status = presentStatus(entry.status);
          return (
            <MenuBarExtra.Item
              key={entry.key}
              title={entry.title}
              subtitle={`${sourceLabel(entry.source)} · ${status.label}`}
              icon={sourceIcon(entry.source)}
              onAction={() => openEntry(entry)}
            />
          );
        })
      ) : (
        <MenuBarExtra.Item title="No tasks need attention" icon={Icon.CheckCircle} />
      )}
      {error ? (
        <MenuBarExtra.Item title="Monitor unavailable" subtitle={error} icon={Icon.Warning} />
      ) : null}
      <MenuBarExtra.Separator />
      <MenuBarExtra.Item
        title="Open raygent"
        icon={Icon.List}
        onAction={() => launchCommand({ name: "threads", type: LaunchType.UserInitiated })}
      />
      <MenuBarExtra.Item
        title="New Agent Task"
        icon={Icon.Plus}
        onAction={() => launchCommand({ name: "new-task", type: LaunchType.UserInitiated })}
      />
    </MenuBarExtra>
  );
}
