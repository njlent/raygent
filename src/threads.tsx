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

import type { CodexThread, LiveThread, Preferences } from "./codex/types";
import type { ControllerClients } from "./codex/controller";
import { connectController } from "./codex/controller";
import { effectiveStatus, presentStatus, threadTitle } from "./codex/presentation";
import { ThreadDetail } from "./thread-detail";

type Filter = "all" | "working" | "attention" | "idle";

export default function ThreadsCommand() {
  const preferences = useMemo(() => getPreferenceValues<Preferences>(), []);
  const [threads, setThreads] = useState<CodexThread[]>([]);
  const [liveThreads, setLiveThreads] = useState<Record<string, LiveThread>>({});
  const [clients, setClients] = useState<ControllerClients>();
  const [filter, setFilter] = useState<Filter>("all");
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string>();
  const clientsRef = useRef<ControllerClients | undefined>(undefined);

  const load = useCallback(
    async (controller = clientsRef.current, showFailure = false) => {
      if (!controller) return;
      try {
        const data = await controller.appServer.listThreads(
          Number(preferences.threadLimit || 50),
          Boolean(preferences.includeSubagents),
        );
        setThreads(data);
        for (const thread of data) controller.desktop?.follow(thread.id);
        setError(undefined);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : String(cause);
        setError(message);
        if (showFailure) {
          await showToast({
            style: Toast.Style.Failure,
            title: "Could not load Codex threads",
            message,
          });
        }
      } finally {
        setIsLoading(false);
      }
    },
    [preferences.includeSubagents, preferences.threadLimit],
  );

  useEffect(() => {
    let active = true;
    let controller: ControllerClients | undefined;
    let onLiveThread: ((live: LiveThread) => void) | undefined;
    void connectController(preferences)
      .then(async (connected) => {
        if (!active) return;
        controller = connected;
        clientsRef.current = connected;
        setClients(connected);
        onLiveThread = (live: LiveThread) => {
          setLiveThreads((current) => ({ ...current, [live.threadId]: live }));
        };
        connected.desktop?.on("liveThread", onLiveThread);
        await load(connected);
      })
      .catch((cause) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setIsLoading(false);
      });

    return () => {
      active = false;
      if (onLiveThread) controller?.desktop?.off("liveThread", onLiveThread);
    };
  }, [load, preferences]);

  useEffect(() => {
    if (!clients) return;
    const timer = setInterval(() => void load(clients), 5_000);
    return () => clearInterval(timer);
  }, [clients, load]);

  const visibleThreads = useMemo(() => {
    return threads
      .filter((thread) => {
        const status = effectiveStatus(thread, liveThreads[thread.id]);
        if (filter === "working")
          return status.type === "active" && status.activeFlags.length === 0;
        if (filter === "attention")
          return status.type === "active" && status.activeFlags.length > 0;
        if (filter === "idle") return status.type !== "active";
        return true;
      })
      .sort((a, b) => {
        const left = presentStatus(effectiveStatus(a, liveThreads[a.id])).rank;
        const right = presentStatus(effectiveStatus(b, liveThreads[b.id])).rank;
        return left - right || b.updatedAt - a.updatedAt;
      });
  }, [filter, liveThreads, threads]);

  return (
    <List
      navigationTitle="Codex Threads"
      isLoading={isLoading}
      searchBarPlaceholder="Search threads, projects, or status…"
      searchBarAccessory={
        <List.Dropdown
          tooltip="Filter by state"
          value={filter}
          onChange={(value) => setFilter(value as Filter)}
        >
          <List.Dropdown.Item title="All Threads" value="all" icon={Icon.List} />
          <List.Dropdown.Item title="Working" value="working" icon={Icon.CircleProgress} />
          <List.Dropdown.Item
            title="Needs Attention"
            value="attention"
            icon={Icon.ExclamationMark}
          />
          <List.Dropdown.Item title="Idle" value="idle" icon={Icon.Circle} />
        </List.Dropdown>
      }
    >
      {error && threads.length === 0 ? (
        <List.EmptyView
          title="Codex Is Unavailable"
          description={error}
          icon={{ source: Icon.ExclamationMark, tintColor: Color.Red }}
          actions={
            <ActionPanel>
              <Action
                title="Retry"
                icon={Icon.ArrowClockwise}
                onAction={() => load(clients, true)}
              />
              <Action title="Open Codex" icon={Icon.AppWindow} onAction={() => open("codex://")} />
            </ActionPanel>
          }
        />
      ) : visibleThreads.length === 0 ? (
        <List.EmptyView
          title="No Matching Threads"
          description="Change the state filter or start a task in Codex."
          icon={Icon.Message}
        />
      ) : (
        visibleThreads.map((thread) => {
          const live = liveThreads[thread.id];
          const status = presentStatus(effectiveStatus(thread, live));
          const project = thread.cwd.split("/").filter(Boolean).at(-1) ?? thread.cwd;
          return (
            <List.Item
              key={thread.id}
              id={thread.id}
              title={threadTitle(thread)}
              subtitle={project}
              keywords={[thread.preview, thread.cwd, status.label, project]}
              icon={{ source: status.icon, tintColor: status.color }}
              accessories={[
                { tag: { value: status.label, color: status.color } },
                { date: new Date(thread.updatedAt * 1_000), tooltip: "Last updated" },
              ]}
              actions={
                <ActionPanel>
                  <Action.Push
                    title="Open Thread"
                    icon={Icon.Sidebar}
                    target={
                      <ThreadDetail
                        initialThread={thread}
                        initialLive={live}
                        preferences={preferences}
                      />
                    }
                  />
                  <Action
                    title="Open in Codex App"
                    icon={Icon.AppWindow}
                    shortcut={Keyboard.Shortcut.Common.OpenWith}
                    onAction={() => open(`codex://threads/${thread.id}`)}
                  />
                  <Action
                    title="Refresh Threads"
                    icon={Icon.ArrowClockwise}
                    shortcut={Keyboard.Shortcut.Common.Refresh}
                    onAction={() => load(clients, true)}
                  />
                  <Action.CopyToClipboard title="Copy Thread ID" content={thread.id} />
                  <Action.CopyToClipboard
                    title="Copy Working Directory"
                    content={thread.cwd}
                    icon={Icon.Folder}
                  />
                </ActionPanel>
              }
            />
          );
        })
      )}
    </List>
  );
}
