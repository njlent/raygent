import {
  Action,
  ActionPanel,
  Color,
  Icon,
  Keyboard,
  List,
  Toast,
  getPreferenceValues,
  open,
  showToast,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { CodexThread, LiveThread, Preferences, ThreadStatus } from "./codex/types";
import type { ControllerClients } from "./codex/controller";
import { connectController, resumeCodexInTerminal } from "./codex/controller";
import { effectiveStatus, presentStatus, threadTitle } from "./codex/presentation";
import { ThreadDetail } from "./thread-detail";
import type { ClaudeThread } from "./claude/types";
import { loadClaudeThreads } from "./claude/history";
import { ClaudeThreadDetail } from "./claude/thread-detail";
import { resumeClaudeInTerminal } from "./claude/runner";
import { codexThreadSource, sourceIcon, sourceLabel, type AgentSource } from "./agents/source";
import { sortNewestFirst } from "./agents/sort";
import { matchesThreadFilter, type ThreadFilter } from "./agents/filter";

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
};

const CODEX_APP_SOURCES = ["vscode", "appServer", "unknown"];
const CODEX_CLI_SOURCES = ["cli", "exec"];

function titleForScope(scope: ThreadScope): string {
  if (scope === "all") return "raygent";
  if (scope === "codex-app") return "Codex App Threads";
  if (scope === "codex-cli") return "Codex CLI Threads";
  return "Claude Code Threads";
}

function sourcesForScope(scope: ThreadScope): string[] | undefined {
  if (scope === "codex-app") return CODEX_APP_SOURCES;
  if (scope === "codex-cli") return CODEX_CLI_SOURCES;
  return undefined;
}

export function AgentThreadsCommand(props: { scope: ThreadScope }) {
  const preferences = useMemo(() => getPreferenceValues<Preferences>(), []);
  const [codexThreads, setCodexThreads] = useState<CodexThread[]>([]);
  const [claudeThreads, setClaudeThreads] = useState<ClaudeThread[]>([]);
  const [liveThreads, setLiveThreads] = useState<Record<string, LiveThread>>({});
  const [clients, setClients] = useState<ControllerClients>();
  const [filter, setFilter] = useState<ThreadFilter>("all");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string>();
  const clientsRef = useRef<ControllerClients | undefined>(undefined);
  const wantsCodex = props.scope !== "claude-code";
  const wantsClaude = props.scope === "all" || props.scope === "claude-code";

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
              sourcesForScope(props.scope),
              true,
            )
            .then((threads) => {
              setCodexThreads(threads);
              for (const thread of threads) {
                if (codexThreadSource(thread) === "codex-app")
                  controller.desktop?.follow(thread.id);
              }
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
    [preferences.includeSubagents, preferences.threadLimit, props.scope, wantsClaude, wantsCodex],
  );

  useEffect(() => {
    let active = true;

    if (!wantsCodex) {
      void load();
      return () => {
        active = false;
      };
    }

    void connectController(preferences)
      .then(async (connected) => {
        if (!active) return;
        clientsRef.current = connected;
        setClients(connected);
        await load(connected);
      })
      .catch((cause) => {
        if (!active) return;
        if (wantsClaude) void load();
        else {
          setError(cause instanceof Error ? cause.message : String(cause));
          setIsLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [load, preferences, wantsClaude, wantsCodex]);

  useEffect(() => {
    if (!clients?.desktop) return;
    const desktop = clients.desktop;
    const onLiveThread = (live: LiveThread) => {
      setLiveThreads((current) => ({ ...current, [live.threadId]: live }));
    };
    desktop.on("liveThread", onLiveThread);
    return () => {
      desktop.off("liveThread", onLiveThread);
    };
  }, [clients]);

  useEffect(() => {
    const timer = setInterval(() => void load(clients), 5_000);
    return () => clearInterval(timer);
  }, [clients, load]);

  const entries = useMemo<Entry[]>(() => {
    const codex = codexThreads.map((thread): Entry => {
      const live = liveThreads[thread.id];
      return {
        key: `codex:${thread.id}`,
        source: codexThreadSource(thread),
        id: thread.id,
        title: threadTitle(thread),
        preview: thread.preview,
        cwd: thread.cwd,
        updatedAt: thread.updatedAt,
        status: effectiveStatus(thread, live),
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
    const limit = Number(preferences.threadLimit || 50);
    return sortNewestFirst([...codex, ...claude])
      .slice(0, limit)
      .filter((entry) => matchesThreadFilter(entry, filter));
  }, [claudeThreads, codexThreads, filter, liveThreads, preferences.threadLimit]);

  async function retryLoad() {
    if (wantsCodex && !clients) {
      setIsLoading(true);
      try {
        const connected = await connectController(preferences);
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

  return (
    <List
      navigationTitle={navigationTitle}
      isLoading={isLoading}
      searchBarPlaceholder="Search current and past agent threads…"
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
                <List.Dropdown.Item
                  title="Codex App"
                  value="codex-app"
                  icon={sourceIcon("codex-app")}
                />
                <List.Dropdown.Item
                  title="Codex CLI"
                  value="codex-cli"
                  icon={sourceIcon("codex-cli")}
                />
                <List.Dropdown.Item
                  title="Claude Code"
                  value="claude-code"
                  icon={sourceIcon("claude-code")}
                />
              </List.Dropdown.Section>
            </>
          ) : null}
        </List.Dropdown>
      }
    >
      {error && entries.length === 0 ? (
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
          description="Change the filter or start a session in Codex or Claude Code."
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
          <List.Section title="Threads">
            {entries.map((entry) => {
              const status = presentStatus(entry.status);
              const project = entry.cwd.split("/").filter(Boolean).at(-1) ?? entry.cwd;
              const sourceAccessory =
                props.scope === "all"
                  ? [{ icon: sourceIcon(entry.source), tooltip: sourceLabel(entry.source) }]
                  : [];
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
                        target={
                          entry.claude ? (
                            <ClaudeThreadDetail
                              initialThread={entry.claude}
                              preferences={preferences}
                            />
                          ) : (
                            <ThreadDetail
                              initialThread={entry.codex!}
                              initialLive={entry.live}
                              preferences={preferences}
                              surface={entry.source as "codex-app" | "codex-cli"}
                            />
                          )
                        }
                      />
                      <Action
                        title={
                          entry.source === "codex-app" ? "Open in Codex App" : "Resume in Terminal"
                        }
                        icon={entry.source === "codex-app" ? Icon.AppWindow : Icon.Terminal}
                        shortcut={Keyboard.Shortcut.Common.OpenWith}
                        onAction={() => openEntry(entry)}
                      />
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
            })}
          </List.Section>
        </>
      )}
    </List>
  );
}

export default function ThreadsCommand() {
  return <AgentThreadsCommand scope="all" />;
}
