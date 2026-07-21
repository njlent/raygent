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
import { effectiveDesktopListStatus, shouldRetainDesktopFollow } from "./codex/desktop-ipc-client";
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
  codex?: CodexThread;
  live?: LiveThread;
  claude?: ClaudeThread;
  openCode?: OpenCodeThread;
};

type ThreadsLaunchContext = { threadKey?: string };

const CODEX_APP_SOURCES = ["vscode", "appServer", "unknown"];
const CODEX_CLI_SOURCES = ["cli", "exec"];

function titleForScope(scope: ThreadScope): string {
  if (scope === "all") return "raygent";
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
      initialThread={props.entry.codex!}
      initialLive={props.entry.live}
      preferences={props.preferences}
      surface={props.entry.source as "codex-app" | "codex-cli"}
    />
  );
}

export function AgentThreadsCommand(props: { scope: ThreadScope; initialThreadKey?: string }) {
  const preferences = useMemo(() => getPreferenceValues<Preferences>(), []);
  const { push } = useNavigation();
  const [codexThreads, setCodexThreads] = useState<CodexThread[]>([]);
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
  const wantsCodexCli =
    (props.scope === "all" || props.scope === "codex-cli") &&
    isAgentSourceEnabled(preferences, "codex-cli");
  const wantsCodex = wantsCodexApp || wantsCodexCli;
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
      wantsOpenCode,
    ],
  );

  useEffect(() => {
    let active = true;

    if (!wantsCodex) {
      void load();
      return () => {
        active = false;
      };
    }

    void connectController(preferences, { connectDesktop: wantsCodexApp })
      .then(async (connected) => {
        if (!active) return;
        clientsRef.current = connected;
        setClients(connected);
        await load(connected);
      })
      .catch((cause) => {
        if (!active) return;
        if (wantsClaude || wantsOpenCode) void load();
        else {
          setError(cause instanceof Error ? cause.message : String(cause));
          setIsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [load, preferences, wantsClaude, wantsCodex, wantsOpenCode]);

  useEffect(() => {
    if (!clients?.desktop) return;
    const desktop = clients.desktop;
    const onLiveThread = (live: LiveThread) => {
      const liveStatus = live.state.threadRuntimeStatus;
      const retain = shouldRetainDesktopFollow(liveStatus);
      if (retain) {
        if (!retainedActiveFollows.current.has(live.threadId)) {
          retainedActiveFollows.current.set(live.threadId, desktop.follow(live.threadId));
        }
      }
      if (liveStatus) {
        setLastKnownDesktopStatuses((current) => ({
          ...current,
          [live.threadId]: liveStatus,
        }));
      }
      setLiveThreads((current) => ({ ...current, [live.threadId]: live }));
      if (!retain) {
        retainedActiveFollows.current.get(live.threadId)?.();
        retainedActiveFollows.current.delete(live.threadId);
      }
    };
    const onLiveThreadRemoved = (threadId: string) => {
      setLiveThreads((current) => {
        if (!current[threadId]) return current;
        const next = { ...current };
        delete next[threadId];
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

  const selectedDesktopThreadId = useMemo(() => {
    if (!selectedEntryId?.startsWith("codex:")) return undefined;
    const threadId = selectedEntryId.slice("codex:".length);
    const thread = codexThreads.find((candidate) => candidate.id === threadId);
    return thread && codexThreadSource(thread) === "codex-app" ? threadId : undefined;
  }, [codexThreads, selectedEntryId]);

  useEffect(() => {
    if (!clients?.desktop || !selectedDesktopThreadId) return;
    return clients.desktop.follow(selectedDesktopThreadId);
  }, [clients, selectedDesktopThreadId]);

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
        const live = liveThreads[thread.id];
        return {
          key: `codex:${thread.id}`,
          source: codexThreadSource(thread),
          id: thread.id,
          title: threadTitle(thread),
          preview: thread.preview,
          cwd: thread.cwd,
          updatedAt: thread.updatedAt,
          status: effectiveDesktopListStatus(
            thread.status,
            live?.state.threadRuntimeStatus,
            lastKnownDesktopStatuses[thread.id],
          ),
          archived: thread.archived,
          codex: thread,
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
    return sortNewestFirst([...codex, ...claude, ...openCode])
      .filter((entry) => matchesThreadFilter(entry, filter))
      .slice(0, limit);
  }, [
    claudeThreads,
    codexThreads,
    filter,
    lastKnownDesktopStatuses,
    liveThreads,
    openCodeThreads,
    preferences.threadLimit,
  ]);
  const projects = useMemo(
    () =>
      [
        ...new Set([
          ...codexThreads.map((thread) => thread.cwd),
          ...claudeThreads.map((thread) => thread.cwd),
          ...openCodeThreads.map((thread) => thread.cwd),
        ]),
      ]
        .filter(Boolean)
        .sort((left, right) => left.localeCompare(right)),
    [claudeThreads, codexThreads, openCodeThreads],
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
    if (wantsCodex && !clients) {
      setIsLoading(true);
      try {
        const connected = await connectController(preferences, { connectDesktop: wantsCodexApp });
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
    const sourceAccessory =
      props.scope === "all"
        ? [{ icon: sourceIcon(entry.source), tooltip: sourceLabel(entry.source) }]
        : [];
    const approval = entry.live?.state.requests?.find(isApprovalRequest);
    const answerApproval = (decision: "accept" | "acceptForSession" | "decline") => {
      if (!approval || !clients?.desktop) return;
      const kind = approval.method.includes("commandExecution") ? "command" : "file";
      return clients.desktop.answerApproval(entry.id, approval.id, kind, decision);
    };
    return (
      <List.Item
        key={entry.key}
        id={entry.key}
        title={entry.title}
        subtitle={project}
        keywords={[
          entry.preview,
          entry.cwd,
          status.label,
          project,
          sourceLabel(entry.source),
          entry.archived ? "archived" : "",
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
            <Action.Push
              title="Open Thread"
              icon={Icon.Sidebar}
              target={<AgentThreadDetail entry={entry} preferences={preferences} />}
            />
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
                  : entry.source === "opencode"
                    ? "Open in OpenCode App"
                    : "Resume in Terminal"
              }
              icon={
                entry.source === "codex-app" || entry.source === "opencode"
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
      searchBarPlaceholder="Search current and past agent threads…"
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
          title="Agent Histories Unavailable"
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
          title="No Matching Threads"
          description="Change the filter or start a session in Codex, Claude Code, or OpenCode."
          icon={Icon.Message}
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
  return <AgentThreadsCommand scope="all" initialThreadKey={props.launchContext?.threadKey} />;
}
