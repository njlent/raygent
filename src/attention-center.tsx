import {
  Cache,
  Color,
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
import { useEffect, useMemo, useRef, useState } from "react";

import {
  effectiveAttentionStatus,
  groupAttentionEntriesByProject,
  selectAttentionEntries,
  shouldOpenClaudeInTerminal,
  attentionThreadTarget,
  updateRecentActivity,
  visibleAttentionEntries,
  type RecentActivity,
} from "./agents/attention";
import { projectName } from "./agents/platform";
import { hasEnabledAgents, isAgentSourceEnabled } from "./agents/preferences";
import { codexThreadSource, sourceLabel, type AgentSource } from "./agents/source";
import { sortNewestFirst } from "./agents/sort";
import type { ControllerClients } from "./codex/controller";
import { connectController, resumeCodexInTerminal } from "./codex/controller";
import { desktopThreadKey, getDesktopIpc, LOCAL_CODEX_HOST_ID } from "./codex/desktop-ipc-client";
import { presentStatus, threadTitle } from "./codex/presentation";
import type { CodexThread, Preferences, ThreadStatus } from "./codex/types";
import { loadClaudeThreads } from "./claude/history";
import { resumeClaudeInTerminal } from "./claude/runner";
import type { ClaudeThread } from "./claude/types";
import { loadOpenCodeThreads } from "./opencode/history";
import { resumeOpenCodeInTerminal } from "./opencode/runner";
import type { OpenCodeThread } from "./opencode/types";

const STATUS_STORAGE_KEY = "attention-center-statuses-v1";
const RECENT_STORAGE_KEY = "attention-center-recent-v1";
const ENTRY_CACHE_KEY = "attention-center-entry-snapshots-v1";
const DESKTOP_PROBE_LIMIT = 3;
const DESKTOP_PROBE_TIMEOUT_MS = 2_000;
const attentionCache = new Cache();

type AttentionEntry = {
  key: string;
  id: string;
  title: string;
  cwd: string;
  source: AgentSource;
  status: ThreadStatus;
  updatedAt: number;
  codex?: CodexThread;
  claude?: ClaudeThread;
  openCode?: OpenCodeThread;
};

function readCachedEntries(): AttentionEntry[] {
  try {
    const value = attentionCache.get(ENTRY_CACHE_KEY);
    const entries = value ? (JSON.parse(value) as AttentionEntry[]) : [];
    return Array.isArray(entries) ? entries.filter((entry) => entry.source !== "codex-remote") : [];
  } catch {
    return [];
  }
}

function cacheEntries(entries: AttentionEntry[]): AttentionEntry[] {
  const snapshots = entries.map((entry) => ({
    key: entry.key,
    id: entry.id,
    title: entry.title,
    cwd: entry.cwd,
    source: entry.source,
    status: entry.status,
    updatedAt: entry.updatedAt,
  }));
  attentionCache.set(ENTRY_CACHE_KEY, JSON.stringify(snapshots));
  return snapshots;
}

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
  const preferences = useMemo(() => getPreferenceValues<Preferences>(), []);
  const enabled = preferences.attentionCenter !== false;
  const wantsCodexApp = isAgentSourceEnabled(preferences, "codex-app");
  const wantsCodexCli = isAgentSourceEnabled(preferences, "codex-cli");
  const wantsCodex = wantsCodexApp || wantsCodexCli;
  const wantsClaude = isAgentSourceEnabled(preferences, "claude-code");
  const wantsOpenCode = isAgentSourceEnabled(preferences, "opencode");
  const anyAgentEnabled = hasEnabledAgents(preferences);
  const recentCount = Number(preferences.attentionRecentCount ?? "5");
  const [clients, setClients] = useState<ControllerClients>();
  const [codexThreads, setCodexThreads] = useState<CodexThread[]>([]);
  const [claudeThreads, setClaudeThreads] = useState<ClaudeThread[]>([]);
  const [openCodeThreads, setOpenCodeThreads] = useState<OpenCodeThread[]>([]);
  const [cachedEntries, setCachedEntries] = useState<AttentionEntry[]>(readCachedEntries);
  const [desktopStatuses, setDesktopStatuses] = useState<Record<string, ThreadStatus>>({});
  const [recentActivity, setRecentActivity] = useState<RecentActivity>({});
  const [recentLoaded, setRecentLoaded] = useState(false);
  const [error, setError] = useState<string>();
  const [connectionError, setConnectionError] = useState<string>();
  const [isLoading, setIsLoading] = useState(enabled);
  const followedThreads = useRef(new Map<string, () => void>());
  const probeTimers = useRef(new Map<string, NodeJS.Timeout>());
  const desktopProbes = useRef(new Map<string, number>());
  const probeResolvers = useRef(new Map<string, () => void>());

  function resolveProbe(key: string) {
    probeResolvers.current.get(key)?.();
    probeResolvers.current.delete(key);
  }

  function releaseFollow(key: string) {
    const timer = probeTimers.current.get(key);
    if (timer) clearTimeout(timer);
    probeTimers.current.delete(key);
    followedThreads.current.get(key)?.();
    followedThreads.current.delete(key);
    resolveProbe(key);
  }

  useEffect(() => {
    if (!enabled) return;
    if (!wantsCodex) {
      setConnectionError(undefined);
      return;
    }
    let active = true;

    void connectController(preferences, { connectDesktop: wantsCodexApp })
      .then((value) => {
        if (!active) return;
        setConnectionError(undefined);
        setClients(value);
      })
      .catch((cause) => {
        if (!active) return;
        setConnectionError(`Codex: ${cause instanceof Error ? cause.message : String(cause)}`);
      });

    return () => {
      active = false;
    };
  }, [enabled, preferences, wantsCodex]);

  useEffect(() => {
    if (!enabled || !wantsCodexApp || clients?.desktop) return;
    let active = true;
    const reconnect = () => {
      void getDesktopIpc().then((desktop) => {
        if (!active || !desktop) return;
        setClients((current) => (current ? { ...current, desktop } : current));
      });
    };
    reconnect();
    const timer = setInterval(reconnect, 5_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [clients?.desktop, enabled, wantsCodexApp]);

  useEffect(() => {
    const desktop = clients?.desktop;
    if (!desktop) return;
    const onThreadStatus = (
      threadId: string,
      status: ThreadStatus,
      hostId = LOCAL_CODEX_HOST_ID,
    ) => {
      const key = desktopThreadKey(threadId, hostId);
      setDesktopStatuses((current) => ({ ...current, [key]: status }));
      resolveProbe(key);
      if (status.type === "active") {
        const timer = probeTimers.current.get(key);
        if (timer) clearTimeout(timer);
        probeTimers.current.delete(key);
      } else {
        releaseFollow(key);
      }
    };
    desktop.on("threadStatus", onThreadStatus);
    return () => {
      desktop.off("threadStatus", onThreadStatus);
      for (const key of followedThreads.current.keys()) releaseFollow(key);
    };
  }, [clients?.desktop]);

  useEffect(() => {
    let active = true;
    void LocalStorage.getItem<string>(RECENT_STORAGE_KEY)
      .then((value) => {
        if (!active || !value) return;
        try {
          setRecentActivity(JSON.parse(value) as RecentActivity);
        } catch {
          setRecentActivity({});
        }
      })
      .finally(() => {
        if (active) setRecentLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let refreshing = false;

    const probeDesktopThreads = (threads: CodexThread[]): Promise<void> => {
      const desktop = wantsCodexApp ? clients?.desktop : undefined;
      if (!desktop) return Promise.resolve();
      const targets = threads
        .filter((thread) => codexThreadSource(thread) === "codex-app")
        .map((thread) => ({
          thread,
          hostId: LOCAL_CODEX_HOST_ID,
          updatedAt: thread.updatedAt,
        }));
      const currentKeys = new Set(
        targets.map(({ thread, hostId }) => desktopThreadKey(thread.id, hostId)),
      );
      for (const key of followedThreads.current.keys()) {
        if (!currentKeys.has(key)) releaseFollow(key);
      }

      const candidates = sortNewestFirst(targets).slice(0, DESKTOP_PROBE_LIMIT);
      const probes: Promise<void>[] = [];
      for (const { thread, hostId } of candidates) {
        const key = desktopThreadKey(thread.id, hostId);
        if (followedThreads.current.has(key)) continue;
        if (desktopProbes.current.get(key) === thread.updatedAt) continue;
        desktopProbes.current.set(key, thread.updatedAt);
        probes.push(
          new Promise<void>((resolve) => {
            probeResolvers.current.set(key, resolve);
          }),
        );
        followedThreads.current.set(key, desktop.followStatus(thread.id, hostId));
        probeTimers.current.set(
          key,
          setTimeout(() => releaseFollow(key), DESKTOP_PROBE_TIMEOUT_MS),
        );
      }
      return Promise.all(probes).then(() => undefined);
    };

    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const codexSources = [
          ...(wantsCodexApp ? ["vscode", "appServer", "unknown"] : []),
          ...(wantsCodexCli ? ["cli", "exec"] : []),
        ];
        const [codexResult, claudeResult, openCodeResult] = await Promise.allSettled([
          wantsCodex && clients
            ? clients.appServer.listThreads(
                Number(preferences.threadLimit || 50),
                false,
                codexSources,
                false,
              )
            : Promise.resolve([] as CodexThread[]),
          wantsClaude
            ? loadClaudeThreads(Number(preferences.threadLimit || 50))
            : Promise.resolve([] as ClaudeThread[]),
          wantsOpenCode
            ? loadOpenCodeThreads(Number(preferences.threadLimit || 50), false, preferences)
            : Promise.resolve([] as OpenCodeThread[]),
        ]);
        if (!active) return;
        if (codexResult.status === "fulfilled") {
          setCodexThreads(codexResult.value);
          await probeDesktopThreads(codexResult.value);
        }
        if (claudeResult.status === "fulfilled") setClaudeThreads(claudeResult.value);
        if (openCodeResult.status === "fulfilled") setOpenCodeThreads(openCodeResult.value);
        const failures = [
          codexResult.status === "rejected" ? `Codex: ${String(codexResult.reason)}` : null,
          claudeResult.status === "rejected" ? `Claude: ${String(claudeResult.reason)}` : null,
          openCodeResult.status === "rejected"
            ? `OpenCode: ${String(openCodeResult.reason)}`
            : null,
        ].filter(Boolean);
        setError(failures.length ? failures.join(" · ") : undefined);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        refreshing = false;
        if (active) setIsLoading(false);
      }
    };

    void refresh();
    const timer = setInterval(() => void refresh(), 2_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [
    clients,
    enabled,
    preferences,
    preferences.threadLimit,
    wantsClaude,
    wantsCodex,
    wantsCodexApp,
    wantsCodexCli,
    wantsOpenCode,
  ]);

  const entries = useMemo<AttentionEntry[]>(
    () =>
      sortNewestFirst([
        ...codexThreads
          .filter((thread) => isAgentSourceEnabled(preferences, codexThreadSource(thread)))
          .map((thread) => ({
            key: `codex:${thread.id}`,
            id: thread.id,
            title: threadTitle(thread),
            cwd: thread.cwd,
            source: codexThreadSource(thread),
            status: effectiveAttentionStatus(
              thread.status,
              desktopStatuses[desktopThreadKey(thread.id)],
            ),
            updatedAt: thread.updatedAt,
            codex: thread,
          })),
        ...claudeThreads.map((thread) => ({
          key: `claude:${thread.id}`,
          id: thread.id,
          title: thread.title,
          cwd: thread.cwd,
          source: "claude-code" as const,
          status: thread.status,
          updatedAt: thread.updatedAt,
          claude: thread,
        })),
        ...openCodeThreads.map((thread) => ({
          key: `opencode:${thread.id}`,
          id: thread.id,
          title: thread.title,
          cwd: thread.cwd,
          source: "opencode" as const,
          status: thread.status,
          updatedAt: thread.updatedAt,
          openCode: thread,
        })),
      ]),
    [claudeThreads, codexThreads, desktopStatuses, openCodeThreads, preferences],
  );

  useEffect(() => {
    if (isLoading) return;
    setCachedEntries(cacheEntries(entries));
  }, [entries, isLoading]);

  useEffect(() => {
    if (isLoading || !recentLoaded) return;
    const next = updateRecentActivity(entries, recentActivity);
    if (JSON.stringify(next) === JSON.stringify(recentActivity)) return;
    setRecentActivity(next);
    void LocalStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  }, [entries, isLoading, recentActivity, recentLoaded]);

  useEffect(() => {
    if (isLoading || preferences.attentionNotifications === false) return;
    void notifyTransitions(entries).catch(() => undefined);
  }, [entries, isLoading, preferences.attentionNotifications]);

  if (!enabled) return null;
  const visibleEntries = visibleAttentionEntries(entries, cachedEntries, isLoading);
  const selected = selectAttentionEntries(visibleEntries, recentActivity, recentCount);
  const projectGroups = groupAttentionEntriesByProject([...selected.active, ...selected.recent]);
  const attentionCount = selected.active.filter((entry) => needsAttention(entry.status)).length;
  const visibleError = [connectionError, error].filter(Boolean).join(" · ");
  const menuBarIcon = attentionCount
    ? Icon.ExclamationMark
    : selected.active.length
      ? Icon.CircleProgress
      : "prism_icon.svg";

  async function openEntry(entry: AttentionEntry) {
    try {
      if (shouldOpenClaudeInTerminal(entry.source, entry.status)) {
        const thread =
          entry.claude ??
          (await loadClaudeThreads(Number(preferences.threadLimit || 50))).find(
            (candidate) => candidate.id === entry.id,
          );
        if (!thread) throw new Error("Claude Code terminal details are unavailable");
        await resumeClaudeInTerminal(thread, preferences);
        return;
      }
      const target = attentionThreadTarget(entry.source, preferences.attentionThreadAction);
      const hasTerminalDetails = Boolean(entry.codex || entry.claude || entry.openCode);
      if (target === "raygent" || (target === "terminal" && !hasTerminalDetails)) {
        await launchCommand({
          name: "threads",
          type: LaunchType.UserInitiated,
          context: { threadKey: entry.key, threadStatus: entry.status },
        });
        return;
      }
      if (target === "codex-app") {
        await open(`codex://threads/${entry.id}`);
        return;
      }
      if (entry.codex) {
        await resumeCodexInTerminal(entry.codex, preferences);
      } else if (entry.claude) {
        await resumeClaudeInTerminal(entry.claude, preferences);
      } else if (entry.openCode) {
        await resumeOpenCodeInTerminal(entry.openCode, preferences);
      } else {
        throw new Error("Terminal resume details are unavailable");
      }
    } catch (cause) {
      await showToast({
        style: Toast.Style.Failure,
        title: `Could not open ${sourceLabel(entry.source)}`,
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  function renderEntry(entry: AttentionEntry) {
    const status = presentStatus(entry.status);
    return (
      <MenuBarExtra.Item
        key={entry.key}
        title={entry.title}
        subtitle={`${status.label} · ${sourceLabel(entry.source)}`}
        tooltip={entry.cwd}
        icon={{ source: status.icon, tintColor: status.color }}
        onAction={() => openEntry(entry)}
      />
    );
  }

  return (
    <MenuBarExtra
      icon={{ source: menuBarIcon, tintColor: Color.PrimaryText }}
      title={selected.active.length ? String(selected.active.length) : undefined}
      tooltip={`${selected.active.length} active · ${attentionCount} need attention`}
      isLoading={isLoading}
    >
      {projectGroups.length ? (
        projectGroups.map(([cwd, projectEntries]) => (
          <MenuBarExtra.Section key={cwd} title={`${projectName(cwd)} (${projectEntries.length})`}>
            {projectEntries.map(renderEntry)}
          </MenuBarExtra.Section>
        ))
      ) : isLoading ? (
        <MenuBarExtra.Section>
          <MenuBarExtra.Item title="Refreshing agent tasks" icon={Icon.ArrowClockwise} />
        </MenuBarExtra.Section>
      ) : (
        <MenuBarExtra.Section>
          <MenuBarExtra.Item title="No active agent tasks" icon={Icon.CheckCircle} />
        </MenuBarExtra.Section>
      )}
      {visibleError ? (
        <MenuBarExtra.Section>
          <MenuBarExtra.Item
            title="Monitor unavailable"
            subtitle={visibleError}
            icon={Icon.Warning}
          />
        </MenuBarExtra.Section>
      ) : null}
      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          title="Open raygent"
          icon={Icon.List}
          onAction={() => launchCommand({ name: "threads", type: LaunchType.UserInitiated })}
        />
        <MenuBarExtra.Item
          title="raygent usage"
          icon={Icon.Gauge}
          onAction={() => launchCommand({ name: "usage", type: LaunchType.UserInitiated })}
        />
        {anyAgentEnabled ? (
          <MenuBarExtra.Item
            title="New Agent Task"
            icon={Icon.Plus}
            onAction={() => launchCommand({ name: "new-task", type: LaunchType.UserInitiated })}
          />
        ) : null}
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
