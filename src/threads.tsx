import {
  Action,
  ActionPanel,
  Color,
  Icon,
  Keyboard,
  type LaunchProps,
  List,
  Toast,
  getPreferenceValues,
  open,
  openExtensionPreferences,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CodexThread, LiveThread, Preferences, ThreadStatus } from "./codex/types";
import {
  desktopThreadKey,
  effectiveDesktopDetailStatus,
  effectiveDesktopListStatus,
  LOCAL_CODEX_HOST_ID,
  shouldRetainDesktopFollow,
} from "./codex/desktop-ipc-client";
import type { ControllerClients } from "./codex/controller";
import { connectController, isApprovalRequest, resumeCodexInTerminal } from "./codex/controller";
import { presentStatus, threadTitle } from "./codex/presentation";
import { ThreadDetail } from "./thread-detail";
import type { ClaudeThread } from "./claude/types";
import { loadClaudeThreads, subscribeClaudeHistory } from "./claude/history";
import { ClaudeThreadDetail } from "./claude/thread-detail";
import { resumeClaudeInTerminal } from "./claude/runner";
import type { OpenCodeThread } from "./opencode/types";
import { loadOpenCodeThreads } from "./opencode/history";
import { OpenCodeThreadDetail } from "./opencode/thread-detail";
import { openOpenCodeApp, resumeOpenCodeInTerminal } from "./opencode/runner";
import { codexThreadSource, sourceIcon, sourceLabel, type AgentSource } from "./agents/source";
import { sortNewestFirst } from "./agents/sort";
import { matchesThreadFilter, type ThreadFilter } from "./agents/filter";
import { NewTaskForm } from "./new-task-form";
import { projectName } from "./agents/platform";
import { APPROVE_ONCE_SHORTCUT, APPROVE_SESSION_SHORTCUT } from "./agents/shortcuts";
import { hasEnabledAgents, isAgentSourceEnabled } from "./agents/preferences";
import { shouldOpenClaudeInTerminal } from "./agents/attention";
import {
  codexRemoteEntryKey,
  loadCodexRemoteThreads,
  type CodexRemoteThread,
} from "./codex/remote-catalog";

export type ThreadScope = "all" | AgentSource;

type Entry = {
  key: string;
  source: AgentSource;
  id: string;
  title: string;
  preview: string;
  cwd: string;
  updatedAt: number;
  status: ThreadStatus;
  archived?: boolean;
  hostId?: string;
  hostLabel?: string;
  codex?: CodexThread;
  live?: LiveThread;
  claude?: ClaudeThread;
  openCode?: OpenCodeThread;
};

type ThreadsLaunchContext = { threadKey?: string; threadStatus?: ThreadStatus };

const CODEX_APP_SOURCES = ["vscode", "appServer", "unknown"];
const CODEX_CLI_SOURCES = ["cli", "exec"];

function titleForScope(scope: ThreadScope): string {
  if (scope === "all") return "raygent";
  if (scope === "codex-remote") return "raygent remote";
  if (scope === "codex-app") return "Codex App Threads";
  if (scope === "codex-cli") return "Codex CLI Threads";
  if (scope === "opencode") return "OpenCode Threads";
  return "Claude Code Threads";
}

function sourcesForScope(
  scope: ThreadScope,
  wantsCodexApp: boolean,
  wantsCodexCli: boolean,
): string[] | undefined {
  if (scope === "codex-app") return CODEX_APP_SOURCES;
  if (scope === "codex-cli") return CODEX_CLI_SOURCES;
  if (scope !== "all") return undefined;
  return [...(wantsCodexApp ? CODEX_APP_SOURCES : []), ...(wantsCodexCli ? CODEX_CLI_SOURCES : [])];
}

function AgentThreadDetail(props: { entry: Entry; preferences: Preferences }) {
  return props.entry.openCode ? (
    <OpenCodeThreadDetail initialThread={props.entry.openCode} preferences={props.preferences} />
  ) : props.entry.claude ? (
    <ClaudeThreadDetail initialThread={props.entry.claude} preferences={props.preferences} />
  ) : (
    <ThreadDetail
      initialThread={{ ...props.entry.codex!, status: props.entry.status }}
      initialLive={props.entry.live}
      preferences={props.preferences}
      surface={props.entry.source === "codex-cli" ? "codex-cli" : "codex-app"}
      hostId={props.entry.hostId}
      hostLabel={props.entry.hostLabel}
    />
  );
}

export function AgentThreadsCommand(props: {
  scope: ThreadScope;
  initialThreadKey?: string;
  initialThreadStatus?: ThreadStatus;
}) {
  const preferences = useMemo(() => getPreferenceValues<Preferences>(), []);
  const { push } = useNavigation();
  const [codexThreads, setCodexThreads] = useState<CodexThread[]>([]);
  const [remoteCodexThreads, setRemoteCodexThreads] = useState<CodexRemoteThread[]>([]);
  const [claudeThreads, setClaudeThreads] = useState<ClaudeThread[]>([]);
  const [openCodeThreads, setOpenCodeThreads] = useState<OpenCodeThread[]>([]);
  const [liveThreads, setLiveThreads] = useState<Record<string, LiveThread>>({});
  const [lastKnownDesktopStatuses, setLastKnownDesktopStatuses] = useState<
    Record<string, ThreadStatus>
  >({});
  const [clients, setClients] = useState<ControllerClients>();
  const [filter, setFilter] = useState<ThreadFilter>("all");
  const [selectedEntryId, setSelectedEntryId] = useState<string | undefined>(
    props.initialThreadKey,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string>();
  const clientsRef = useRef<ControllerClients | undefined>(undefined);
  const retainedActiveFollows = useRef(new Map<string, () => void>());
  const openedInitialThread = useRef(false);
  const wantsCodexApp =
    (props.scope === "all" || props.scope === "codex-app") &&
    isAgentSourceEnabled(preferences, "codex-app");
  const wantsCodexRemote =
    props.scope === "codex-remote" && isAgentSourceEnabled(preferences, "codex-remote");
  const wantsCodexCli =
    (props.scope === "all" || props.scope === "codex-cli") &&
    isAgentSourceEnabled(preferences, "codex-cli");
  const wantsCodex = wantsCodexApp || wantsCodexCli;
  const needsCodexConnection = wantsCodex || wantsCodexRemote;
  const wantsClaude =
    (props.scope === "all" || props.scope === "claude-code") &&
    isAgentSourceEnabled(preferences, "claude-code");
  const wantsOpenCode =
    (props.scope === "all" || props.scope === "opencode") &&
    isAgentSourceEnabled(preferences, "opencode");
  const anyAgentEnabled = hasEnabledAgents(preferences);
  const scopeEnabled = props.scope === "all" || isAgentSourceEnabled(preferences, props.scope);

  const load = useCallback(
    async (controller = clientsRef.current, showFailure = false) => {
      const failures: string[] = [];
      const limit = Number(preferences.threadLimit || 50);
      const jobs: Promise<void>[] = [];

      if (wantsCodex && !controller) {
        failures.push("Codex: connection unavailable");
      } else if (wantsCodex && controller) {
        jobs.push(
          controller.appServer
            .listThreads(
              limit,
              props.scope === "all" && Boolean(preferences.includeSubagents),
              sourcesForScope(props.scope, wantsCodexApp, wantsCodexCli),
              true,
            )
            .then((threads) => {
              setCodexThreads(threads);
            })
            .catch((cause) => {
              failures.push(`Codex: ${cause instanceof Error ? cause.message : String(cause)}`);
            }),
        );
      }

      if (wantsCodexRemote) {
        jobs.push(
          Promise.resolve()
            .then(() => loadCodexRemoteThreads(limit))
            .then(setRemoteCodexThreads)
            .catch((cause) => {
              failures.push(
                `Codex Remote: ${cause instanceof Error ? cause.message : String(cause)}`,
              );
            }),
        );
      }

      if (wantsClaude) {
        jobs.push(
          loadClaudeThreads(limit)
            .then(setClaudeThreads)
            .catch((cause) => {
              failures.push(
                `Claude Code: ${cause instanceof Error ? cause.message : String(cause)}`,
              );
            }),
        );
      }

      if (wantsOpenCode) {
        jobs.push(
          loadOpenCodeThreads(
            limit,
            props.scope === "all" && Boolean(preferences.includeSubagents),
            preferences,
          )
            .then(setOpenCodeThreads)
            .catch((cause) => {
              failures.push(`OpenCode: ${cause instanceof Error ? cause.message : String(cause)}`);
            }),
        );
      }

      await Promise.all(jobs);
      const message = failures.join("\n");
      setError(message || undefined);
      setIsLoading(false);
      if (showFailure && message) {
        await showToast({
          style: Toast.Style.Failure,
          title: "Could not refresh threads",
          message,
        });
      }
    },
    [
      preferences,
      preferences.includeSubagents,
      preferences.threadLimit,
      props.scope,
      wantsClaude,
      wantsCodex,
      wantsCodexApp,
      wantsCodexCli,
      wantsCodexRemote,
      wantsOpenCode,
    ],
  );

  useEffect(() => {
    let active = true;

    if (!needsCodexConnection) {
      void load();
      return () => {
        active = false;
      };
    }

    void connectController(preferences, { connectDesktop: wantsCodexApp || wantsCodexRemote })
      .then(async (connected) => {
        if (!active) return;
        clientsRef.current = connected;
        setClients(connected);
        await load(connected);
      })
      .catch((cause) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        void load();
      });

    return () => {
      active = false;
    };
  }, [load, needsCodexConnection, preferences, wantsCodexApp, wantsCodexRemote]);

  useEffect(() => {
    if (!clients?.desktop) return;
    const desktop = clients.desktop;
    const onLiveThread = (live: LiveThread) => {
      const key = desktopThreadKey(live.threadId, live.hostId);
      const liveStatus = live.state.threadRuntimeStatus;
      const retain = shouldRetainDesktopFollow(liveStatus);
      if (retain) {
        if (!retainedActiveFollows.current.has(key)) {
          retainedActiveFollows.current.set(key, desktop.follow(live.threadId, live.hostId));
        }
      }
      if (liveStatus) {
        setLastKnownDesktopStatuses((current) => ({
          ...current,
          [key]: liveStatus,
        }));
      }
      setLiveThreads((current) => ({ ...current, [key]: live }));
      if (!retain) {
        retainedActiveFollows.current.get(key)?.();
        retainedActiveFollows.current.delete(key);
      }
    };
    const onLiveThreadRemoved = (threadId: string, hostId: string) => {
      const key = desktopThreadKey(threadId, hostId);
      setLiveThreads((current) => {
        if (!current[key]) return current;
        const next = { ...current };
        delete next[key];
        return next;
      });
    };
    desktop.on("liveThread", onLiveThread);
    desktop.on("liveThreadRemoved", onLiveThreadRemoved);
    return () => {
      desktop.off("liveThread", onLiveThread);
      desktop.off("liveThreadRemoved", onLiveThreadRemoved);
      for (const release of retainedActiveFollows.current.values()) release();
      retainedActiveFollows.current.clear();
    };
  }, [clients]);

  const selectedDesktopThread = useMemo(() => {
    if (selectedEntryId?.startsWith("codex:")) {
      const threadId = selectedEntryId.slice("codex:".length);
      const thread = codexThreads.find((candidate) => candidate.id === threadId);
      if (thread && codexThreadSource(thread) === "codex-app") {
        return { threadId, hostId: LOCAL_CODEX_HOST_ID };
      }
    }
    const remote = remoteCodexThreads.find(
      (candidate) => codexRemoteEntryKey(candidate) === selectedEntryId,
    );
    return remote ? { threadId: remote.thread.id, hostId: remote.hostId } : undefined;
  }, [codexThreads, remoteCodexThreads, selectedEntryId]);

  useEffect(() => {
    if (!clients?.desktop || !selectedDesktopThread) return;
    return clients.desktop.follow(selectedDesktopThread.threadId, selectedDesktopThread.hostId);
  }, [clients, selectedDesktopThread]);

  useEffect(() => {
    const timer = setInterval(() => void load(clients), 5_000);
    return () => clearInterval(timer);
  }, [clients, load]);

  useEffect(() => {
    if (!wantsClaude) return;
    return subscribeClaudeHistory(() => void load(clients));
  }, [clients, load, wantsClaude]);

  const entries = useMemo<Entry[]>(() => {
    const codex = codexThreads
      .filter((thread) => isAgentSourceEnabled(preferences, codexThreadSource(thread)))
      .map((thread): Entry => {
        const desktopKey = desktopThreadKey(thread.id);
        const live = liveThreads[desktopKey];
        const liveStatus = live?.state.threadRuntimeStatus;
        const launchedStatus =
          props.initialThreadKey === `codex:${thread.id}` ? props.initialThreadStatus : undefined;
        return {
          key: `codex:${thread.id}`,
          source: codexThreadSource(thread),
          id: thread.id,
          title: threadTitle(thread),
          preview: thread.preview,
          cwd: thread.cwd,
          updatedAt: thread.updatedAt,
          status: effectiveDesktopDetailStatus(
            effectiveDesktopListStatus(
              thread.status,
              liveStatus,
              lastKnownDesktopStatuses[desktopKey],
            ),
            liveStatus,
            launchedStatus,
          ),
          archived: thread.archived,
          codex: thread,
          live,
        };
      });
    const remoteCodex = remoteCodexThreads.map((remote): Entry => {
      const desktopKey = desktopThreadKey(remote.thread.id, remote.hostId);
      const live = liveThreads[desktopKey];
      return {
        key: codexRemoteEntryKey(remote),
        source: "codex-remote",
        id: remote.thread.id,
        title: threadTitle(remote.thread),
        preview: remote.thread.preview,
        cwd: remote.thread.cwd,
        updatedAt: remote.thread.updatedAt,
        status: effectiveDesktopListStatus(
          remote.thread.status,
          live?.state.threadRuntimeStatus,
          lastKnownDesktopStatuses[desktopKey],
        ),
        hostId: remote.hostId,
        hostLabel: remote.hostLabel,
        codex: remote.thread,
        live,
      };
    });
    const claude = claudeThreads.map((thread): Entry => ({
      key: `claude:${thread.id}`,
      source: "claude-code",
      id: thread.id,
      title: thread.title,
      preview: thread.preview,
      cwd: thread.cwd,
      updatedAt: thread.updatedAt,
      status: thread.status,
      claude: thread,
    }));
    const openCode = openCodeThreads.map((thread): Entry => ({
      key: `opencode:${thread.id}`,
      source: "opencode",
      id: thread.id,
      title: thread.title,
      preview: thread.preview,
      cwd: thread.cwd,
      updatedAt: thread.updatedAt,
      status: thread.status,
      archived: thread.archived,
      openCode: thread,
    }));
    const limit = Number(preferences.threadLimit || 50);
    return sortNewestFirst([...codex, ...remoteCodex, ...claude, ...openCode])
      .filter((entry) => matchesThreadFilter(entry, filter))
      .slice(0, limit);
  }, [
    claudeThreads,
    codexThreads,
    filter,
    lastKnownDesktopStatuses,
    liveThreads,
    openCodeThreads,
    remoteCodexThreads,
    props.initialThreadKey,
    props.initialThreadStatus,
    preferences.threadLimit,
  ]);
  const projects = useMemo(
    () =>
      [
        ...new Set([
          ...codexThreads.map((thread) => thread.cwd),
          ...remoteCodexThreads.map((remote) => remote.thread.cwd),
          ...claudeThreads.map((thread) => thread.cwd),
          ...openCodeThreads.map((thread) => thread.cwd),
        ]),
      ]
        .filter(Boolean)
        .sort((left, right) => left.localeCompare(right)),
    [claudeThreads, codexThreads, openCodeThreads, remoteCodexThreads],
  );

  useEffect(() => {
    if (!props.initialThreadKey || openedInitialThread.current) return;
    const entry = entries.find((candidate) => candidate.key === props.initialThreadKey);
    if (!entry) return;
    openedInitialThread.current = true;
    setSelectedEntryId(entry.key);
    push(<AgentThreadDetail entry={entry} preferences={preferences} />);
  }, [entries, preferences, props.initialThreadKey, push]);

  async function retryLoad() {
    if (needsCodexConnection && !clients) {
      setIsLoading(true);
      try {
        const connected = await connectController(preferences, {
          connectDesktop: wantsCodexApp || wantsCodexRemote,
        });
        clientsRef.current = connected;
        setClients(connected);
        await load(connected, true);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
        setIsLoading(false);
        await showToast({
          style: Toast.Style.Failure,
          title: "Could not connect to Codex",
          message,
        });
      }
      return;
    }
    await load(clients, true);
  }

  async function openEntry(entry: Entry) {
    try {
      if (entry.source === "codex-app") {
        await open(`codex://threads/${entry.id}`);
      } else if (entry.source === "codex-remote") {
        await open(`codex://threads/${entry.id}`);
      } else if (entry.codex) {
        await resumeCodexInTerminal(entry.codex, preferences);
      } else if (entry.claude) {
        await resumeClaudeInTerminal(entry.claude, preferences);
      } else if (entry.openCode) {
        await openOpenCodeApp(entry.openCode.cwd);
      }
    } catch (cause) {
      await showToast({
        style: Toast.Style.Failure,
        title: `Could not open ${sourceLabel(entry.source)}`,
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const navigationTitle = titleForScope(props.scope);
  const attentionEnabled = preferences.attentionCenter !== false;
  const attentionEntries = attentionEnabled
    ? entries.filter(
        (entry) => entry.status.type === "active" && entry.status.activeFlags.length > 0,
      )
    : [];
  const regularEntries = attentionEnabled
    ? entries.filter((entry) => !attentionEntries.includes(entry))
    : entries;
  const groupedProjects = regularEntries.reduce((groups, entry) => {
    const group = groups.get(entry.cwd) ?? [];
    group.push(entry);
    groups.set(entry.cwd, group);
    return groups;
  }, new Map<string, Entry[]>());
  const projectGroups = [...groupedProjects.entries()].sort(
    ([, left], [, right]) => (right[0]?.updatedAt ?? 0) - (left[0]?.updatedAt ?? 0),
  );

  function renderEntry(entry: Entry) {
    const status = presentStatus(entry.status);
    const project = projectName(entry.cwd);
    const subtitle = entry.hostLabel ? `${project} · ${entry.hostLabel}` : project;
    const sourceAccessory =
      props.scope === "all"
        ? [{ icon: sourceIcon(entry.source), tooltip: sourceLabel(entry.source) }]
        : [];
    const approval = entry.live?.state.requests?.find(isApprovalRequest);
    const reviewClaudeInTerminal = shouldOpenClaudeInTerminal(entry.source, entry.status);
    const answerApproval = (decision: "accept" | "acceptForSession" | "decline") => {
      if (!approval || !clients?.desktop) return;
      const kind = approval.method.includes("commandExecution") ? "command" : "file";
      return clients.desktop.answerApproval(entry.id, approval.id, kind, decision, entry.hostId);
    };
    return (
      <List.Item
        key={entry.key}
        id={entry.key}
        title={entry.title}
        subtitle={subtitle}
        keywords={[
          entry.preview,
          entry.cwd,
          status.label,
          project,
          sourceLabel(entry.source),
          entry.archived ? "archived" : "",
          entry.hostLabel ?? "",
        ]}
        icon={{ source: status.icon, tintColor: status.color }}
        accessories={[
          {
            tag: {
              value: entry.archived ? "Archived" : status.label,
              color: status.color,
            },
          },
          { date: new Date(entry.updatedAt * 1_000), tooltip: "Last updated" },
          ...sourceAccessory,
        ]}
        actions={
          <ActionPanel>
            {reviewClaudeInTerminal ? (
              <Action
                title="Review Request in Terminal"
                icon={Icon.Terminal}
                onAction={() => openEntry(entry)}
              />
            ) : (
              <Action.Push
                title="Open Thread"
                icon={Icon.Sidebar}
                target={<AgentThreadDetail entry={entry} preferences={preferences} />}
              />
            )}
            {approval ? (
              <>
                <Action
                  title="Approve Once"
                  icon={Icon.CheckCircle}
                  shortcut={APPROVE_ONCE_SHORTCUT}
                  onAction={() => answerApproval("accept")}
                />
                <Action
                  title="Approve for Session"
                  icon={Icon.Shield}
                  shortcut={APPROVE_SESSION_SHORTCUT}
                  onAction={() => answerApproval("acceptForSession")}
                />
                <Action
                  title="Decline Approval"
                  icon={Icon.XMarkCircle}
                  style={Action.Style.Destructive}
                  onAction={() => answerApproval("decline")}
                />
              </>
            ) : null}
            {anyAgentEnabled ? (
              <Action.Push
                title="New Agent Task"
                icon={Icon.Plus}
                target={<NewTaskForm onCreated={() => load(clients)} />}
              />
            ) : null}
            <Action
              title={
                entry.source === "codex-app"
                  ? "Open in Codex App"
                  : entry.source === "codex-remote"
                    ? "Open in ChatGPT"
                    : entry.source === "opencode"
                      ? "Open in OpenCode App"
                      : "Resume in Terminal"
              }
              icon={
                entry.source === "codex-app" ||
                entry.source === "codex-remote" ||
                entry.source === "opencode"
                  ? Icon.AppWindow
                  : Icon.Terminal
              }
              shortcut={Keyboard.Shortcut.Common.OpenWith}
              onAction={() => openEntry(entry)}
            />
            {entry.openCode ? (
              <Action
                title="Resume in Terminal"
                icon={Icon.Terminal}
                onAction={() => resumeOpenCodeInTerminal(entry.openCode!, preferences)}
              />
            ) : null}
            <Action
              title="Refresh Threads"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={retryLoad}
            />
            <Action.CopyToClipboard title="Copy Thread ID" content={entry.id} />
            <Action.CopyToClipboard
              title="Copy Working Directory"
              content={entry.cwd}
              icon={Icon.Folder}
            />
          </ActionPanel>
        }
      />
    );
  }

  return (
    <List
      navigationTitle={navigationTitle}
      isLoading={isLoading}
      searchBarPlaceholder={
        props.scope === "codex-remote"
          ? "Search remote Codex threads…"
          : "Search current and past agent threads…"
      }
      selectedItemId={selectedEntryId}
      onSelectionChange={(id) => setSelectedEntryId(id ?? undefined)}
      searchBarAccessory={
        <List.Dropdown
          tooltip="Filter threads"
          value={filter}
          onChange={(value) => setFilter(value as ThreadFilter)}
        >
          <List.Dropdown.Item title="All Threads" value="all" icon={Icon.List} />
          <List.Dropdown.Item title="Working" value="working" icon={Icon.CircleProgress} />
          <List.Dropdown.Item
            title="Needs Attention"
            value="attention"
            icon={Icon.ExclamationMark}
          />
          <List.Dropdown.Item title="Idle and Past" value="idle" icon={Icon.Clock} />
          {props.scope === "all" ? (
            <>
              <List.Dropdown.Section title="Source">
                {isAgentSourceEnabled(preferences, "codex-app") ? (
                  <List.Dropdown.Item
                    title="Codex App"
                    value="codex-app"
                    icon={sourceIcon("codex-app")}
                  />
                ) : null}
                {isAgentSourceEnabled(preferences, "codex-cli") ? (
                  <List.Dropdown.Item
                    title="Codex CLI"
                    value="codex-cli"
                    icon={sourceIcon("codex-cli")}
                  />
                ) : null}
                {isAgentSourceEnabled(preferences, "claude-code") ? (
                  <List.Dropdown.Item
                    title="Claude Code"
                    value="claude-code"
                    icon={sourceIcon("claude-code")}
                  />
                ) : null}
                {isAgentSourceEnabled(preferences, "opencode") ? (
                  <List.Dropdown.Item
                    title="OpenCode"
                    value="opencode"
                    icon={sourceIcon("opencode")}
                  />
                ) : null}
              </List.Dropdown.Section>
            </>
          ) : null}
          {preferences.groupByProject && projects.length ? (
            <List.Dropdown.Section title="Project">
              {projects.map((cwd) => (
                <List.Dropdown.Item
                  key={cwd}
                  title={projectName(cwd)}
                  value={`project:${cwd}`}
                  icon={Icon.Folder}
                />
              ))}
            </List.Dropdown.Section>
          ) : null}
        </List.Dropdown>
      }
    >
      {!scopeEnabled || (props.scope === "all" && !anyAgentEnabled) ? (
        <List.EmptyView
          title={props.scope === "all" ? "No Agents Enabled" : `${navigationTitle} Disabled`}
          description="Enable the agents installed on this computer in raygent's extension settings."
          icon={Icon.Gear}
          actions={
            <ActionPanel>
              <Action
                title="Open Extension Settings"
                icon={Icon.Gear}
                onAction={openExtensionPreferences}
              />
            </ActionPanel>
          }
        />
      ) : error && entries.length === 0 ? (
        <List.EmptyView
          title={
            props.scope === "codex-remote"
              ? "Remote Threads Unavailable"
              : "Agent Histories Unavailable"
          }
          description={error}
          icon={{ source: Icon.ExclamationMark, tintColor: Color.Red }}
          actions={
            <ActionPanel>
              <Action title="Retry" icon={Icon.ArrowClockwise} onAction={retryLoad} />
            </ActionPanel>
          }
        />
      ) : entries.length === 0 ? (
        <List.EmptyView
          title={props.scope === "codex-remote" ? "No Remote Threads" : "No Matching Threads"}
          description={
            props.scope === "codex-remote"
              ? "Connect a remote host in ChatGPT, then start a Codex thread there."
              : "Change the filter or start a session in Codex, Claude Code, or OpenCode."
          }
          icon={props.scope === "codex-remote" ? Icon.Network : Icon.Message}
        />
      ) : (
        <>
          {error ? (
            <List.Section title="Partial Results">
              <List.Item
                id="partial-results-warning"
                title="Some agent histories could not be loaded"
                subtitle={error}
                icon={{ source: Icon.Warning, tintColor: Color.Yellow }}
                actions={
                  <ActionPanel>
                    <Action title="Retry" icon={Icon.ArrowClockwise} onAction={retryLoad} />
                  </ActionPanel>
                }
              />
            </List.Section>
          ) : null}
          {attentionEntries.length ? (
            <List.Section title="Needs Attention" subtitle={`${attentionEntries.length}`}>
              {attentionEntries.map(renderEntry)}
            </List.Section>
          ) : null}
          {preferences.groupByProject ? (
            projectGroups.map(([cwd, projectEntries]) => (
              <List.Section key={cwd} title={projectName(cwd)} subtitle={cwd}>
                {projectEntries.map(renderEntry)}
              </List.Section>
            ))
          ) : regularEntries.length ? (
            <List.Section title="Threads">{regularEntries.map(renderEntry)}</List.Section>
          ) : null}
        </>
      )}
    </List>
  );
}

export default function ThreadsCommand(
  props: LaunchProps<{ launchContext?: ThreadsLaunchContext }>,
) {
  return (
    <AgentThreadsCommand
      scope="all"
      initialThreadKey={props.launchContext?.threadKey}
      initialThreadStatus={props.launchContext?.threadStatus}
    />
  );
}
