import { Action, ActionPanel, Detail, Icon, Keyboard, Toast, open, showToast } from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  AppServerMessage,
  CodexThread,
  DesktopRequest,
  LiveThread,
  Preferences,
} from "./codex/types";
import type { ControllerClients } from "./codex/controller";
import {
  appServerRequestThreadId,
  connectController,
  interruptThread,
  isApprovalRequest,
  respondToAppServerApproval,
  sendThreadMessage,
} from "./codex/controller";
import {
  effectiveStatus,
  latestActiveTurnId,
  pendingDesktopRequests,
  presentStatus,
  renderConversationMarkdown,
  requestSummary,
  threadTitle,
} from "./codex/presentation";
import { PromptForm, RequestInputForm } from "./prompt-form";

export function ThreadDetail(props: {
  initialThread: CodexThread;
  initialLive?: LiveThread;
  preferences: Preferences;
}) {
  const [thread, setThread] = useState(props.initialThread);
  const [live, setLive] = useState<LiveThread | undefined>(props.initialLive);
  const [clients, setClients] = useState<ControllerClients>();
  const [appRequests, setAppRequests] = useState<AppServerMessage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const refreshTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  const clientsRef = useRef<ControllerClients | undefined>(undefined);

  const refresh = useCallback(
    async (controller = clientsRef.current) => {
      if (!controller) return;
      try {
        const fresh = await controller.appServer.readThread(thread.id);
        setThread(fresh);
        setLoadError(undefined);
      } catch (cause) {
        setLoadError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setIsLoading(false);
      }
    },
    [thread.id],
  );

  useEffect(() => {
    let active = true;
    let controller: ControllerClients | undefined;
    let onLiveThread: ((next: LiveThread) => void) | undefined;
    let onNotification: ((message: AppServerMessage) => void) | undefined;
    let onServerRequest: ((message: AppServerMessage) => void) | undefined;

    void connectController(props.preferences)
      .then(async (connected) => {
        if (!active) return;
        controller = connected;
        clientsRef.current = connected;
        setClients(connected);
        connected.desktop?.follow(thread.id);
        onLiveThread = (next: LiveThread) => {
          if (next.threadId === thread.id) setLive(next);
        };
        onNotification = (message: AppServerMessage) => {
          const params = message.params as Record<string, unknown> | undefined;
          if (params?.threadId !== thread.id) return;
          if (message.method === "thread/status/changed" && params.status) {
            setThread((current) => ({
              ...current,
              status: params.status as CodexThread["status"],
            }));
          }
          clearTimeout(refreshTimer.current);
          refreshTimer.current = setTimeout(() => void refresh(connected), 120);
        };
        onServerRequest = (message: AppServerMessage) => {
          if (appServerRequestThreadId(message) === thread.id) {
            setAppRequests((current) => [...current, message]);
          }
        };
        connected.desktop?.on("liveThread", onLiveThread);
        connected.appServer.on("notification", onNotification);
        connected.appServer.on("serverRequest", onServerRequest);
        await refresh(connected);
      })
      .catch((cause) => {
        if (!active) return;
        setLoadError(cause instanceof Error ? cause.message : String(cause));
        setIsLoading(false);
      });

    return () => {
      active = false;
      clearTimeout(refreshTimer.current);
      if (onLiveThread) controller?.desktop?.off("liveThread", onLiveThread);
      if (onNotification) controller?.appServer.off("notification", onNotification);
      if (onServerRequest) controller?.appServer.off("serverRequest", onServerRequest);
    };
  }, [props.preferences, refresh, thread.id]);

  useEffect(() => {
    if (!clients || live) return;
    const active = thread.status.type === "active";
    if (!active) return;
    const timer = setInterval(() => void refresh(), 1_500);
    return () => clearInterval(timer);
  }, [clients, live, refresh, thread.status.type]);

  const status = presentStatus(effectiveStatus(thread, live));
  const desktopRequests = pendingDesktopRequests(live);
  const activeTurnId = latestActiveTurnId(thread, live);
  const markdown = useMemo(
    () => renderConversationMarkdown(thread, live, loadError),
    [thread, live, loadError],
  );

  async function sendMessage(text: string) {
    if (!clients) throw new Error("Codex connection is not ready");
    await sendThreadMessage(clients, thread.id, text);
    await refresh(clients);
  }

  async function interrupt() {
    if (!clients) return;
    const toast = await showToast({ style: Toast.Style.Animated, title: "Stopping Codex…" });
    try {
      await interruptThread(clients, thread, live, activeTurnId);
      toast.style = Toast.Style.Success;
      toast.title = "Codex stopped";
      await refresh(clients);
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Could not stop Codex";
      toast.message = cause instanceof Error ? cause.message : String(cause);
    }
  }

  async function answerDesktopApproval(
    request: DesktopRequest,
    decision: "accept" | "acceptForSession" | "decline",
  ) {
    if (!clients?.desktop || !isApprovalRequest(request)) return;
    const kind = request.method.includes("commandExecution") ? "command" : "file";
    await clients.desktop.answerApproval(thread.id, request.id, kind, decision);
  }

  async function answerDesktopPermissions(
    request: DesktopRequest,
    scope: "turn" | "session" | "decline",
  ) {
    if (!clients?.desktop) return;
    const requested = request.params.permissions;
    const permissions =
      scope === "decline" || typeof requested !== "object" || requested === null
        ? {}
        : Object.fromEntries(Object.entries(requested).filter(([, value]) => value !== null));
    await clients.desktop.answerPermissions(thread.id, request.id, {
      permissions,
      scope: scope === "session" ? "session" : "turn",
    });
  }

  function answerAppApproval(
    message: AppServerMessage,
    decision: "accept" | "acceptForSession" | "decline",
  ) {
    if (!clients || message.id === undefined) return;
    respondToAppServerApproval(clients.appServer, message.id, decision);
    setAppRequests((current) => current.filter((request) => request.id !== message.id));
  }

  function answerAppUserInput(
    message: AppServerMessage,
    answers: Record<string, { answers: string[] }>,
  ) {
    if (!clients || message.id === undefined)
      return Promise.reject(new Error("Codex is not ready"));
    clients.appServer.respond(message.id, { answers });
    setAppRequests((current) => current.filter((request) => request.id !== message.id));
    return Promise.resolve();
  }

  function answerAppPermissions(message: AppServerMessage, scope: "turn" | "session" | "decline") {
    if (!clients || message.id === undefined) return;
    const params = message.params as Record<string, unknown> | undefined;
    const requested = params?.permissions;
    const permissions =
      scope === "decline" || typeof requested !== "object" || requested === null
        ? {}
        : Object.fromEntries(Object.entries(requested).filter(([, value]) => value !== null));
    clients.appServer.respond(message.id, {
      permissions,
      scope: scope === "session" ? "session" : "turn",
    });
    setAppRequests((current) => current.filter((request) => request.id !== message.id));
  }

  const working = effectiveStatus(thread, live).type === "active";
  const model = live?.state.latestModel;

  return (
    <Detail
      navigationTitle={threadTitle(thread)}
      isLoading={isLoading}
      markdown={markdown}
      metadata={
        <Detail.Metadata>
          <Detail.Metadata.TagList title="State">
            <Detail.Metadata.TagList.Item text={status.label} color={status.color} />
          </Detail.Metadata.TagList>
          <Detail.Metadata.Label title="Project" text={thread.cwd} icon={Icon.Folder} />
          {typeof model === "string" ? (
            <Detail.Metadata.Label title="Model" text={model} icon={Icon.Stars} />
          ) : null}
          <Detail.Metadata.Label
            title="Updated"
            text={new Date(thread.updatedAt * 1_000).toLocaleString()}
            icon={Icon.Clock}
          />
          <Detail.Metadata.Separator />
          <Detail.Metadata.Label
            title="Transport"
            text={live ? "Codex desktop · live" : "Codex app-server"}
            icon={live ? Icon.Bolt : Icon.Terminal}
          />
        </Detail.Metadata>
      }
      actions={
        <ActionPanel>
          <ActionPanel.Section title="Interact">
            <Action.Push
              title={working ? "Steer Codex" : "Send Message"}
              icon={Icon.Message}
              target={
                <PromptForm
                  title={working ? "Steer Codex" : "Send Message"}
                  placeholder={
                    working ? "Add context or redirect the current turn…" : "Ask Codex to continue…"
                  }
                  onSubmit={sendMessage}
                />
              }
            />
            {working ? (
              <Action
                title="Stop Current Turn"
                icon={Icon.Stop}
                style={Action.Style.Destructive}
                onAction={interrupt}
              />
            ) : null}
          </ActionPanel.Section>

          {desktopRequests.map((request) =>
            isApprovalRequest(request) ? (
              <ActionPanel.Section key={String(request.id)} title={requestSummary(request)}>
                <Action
                  title="Approve Once"
                  icon={Icon.CheckCircle}
                  onAction={() => answerDesktopApproval(request, "accept")}
                />
                <Action
                  title="Approve for Session"
                  icon={Icon.Shield}
                  onAction={() => answerDesktopApproval(request, "acceptForSession")}
                />
                <Action
                  title="Decline"
                  icon={Icon.XMarkCircle}
                  style={Action.Style.Destructive}
                  onAction={() => answerDesktopApproval(request, "decline")}
                />
              </ActionPanel.Section>
            ) : request.method === "item/permissions/requestApproval" && clients?.desktop ? (
              <ActionPanel.Section key={String(request.id)} title="Codex Requests Permissions">
                <Action
                  title="Allow for Turn"
                  icon={Icon.CheckCircle}
                  onAction={() => answerDesktopPermissions(request, "turn")}
                />
                <Action
                  title="Allow for Session"
                  icon={Icon.Shield}
                  onAction={() => answerDesktopPermissions(request, "session")}
                />
                <Action
                  title="Decline Permissions"
                  icon={Icon.XMarkCircle}
                  style={Action.Style.Destructive}
                  onAction={() => answerDesktopPermissions(request, "decline")}
                />
              </ActionPanel.Section>
            ) : request.method === "item/tool/requestUserInput" && clients?.desktop ? (
              <ActionPanel.Section key={String(request.id)} title="Codex Needs Input">
                <Action.Push
                  title="Answer Codex"
                  icon={Icon.QuestionMarkCircle}
                  target={
                    <RequestInputForm
                      request={request}
                      onSubmit={(answers) =>
                        clients.desktop!.answerUserInput(thread.id, request.id, answers)
                      }
                    />
                  }
                />
              </ActionPanel.Section>
            ) : null,
          )}

          {appRequests.map((request) => {
            if (
              request.method === "item/commandExecution/requestApproval" ||
              request.method === "item/fileChange/requestApproval"
            ) {
              return (
                <ActionPanel.Section key={String(request.id)} title="Codex App-Server Approval">
                  <Action
                    title="Approve Once"
                    icon={Icon.CheckCircle}
                    onAction={() => answerAppApproval(request, "accept")}
                  />
                  <Action
                    title="Approve for Session"
                    icon={Icon.Shield}
                    onAction={() => answerAppApproval(request, "acceptForSession")}
                  />
                  <Action
                    title="Decline"
                    icon={Icon.XMarkCircle}
                    style={Action.Style.Destructive}
                    onAction={() => answerAppApproval(request, "decline")}
                  />
                </ActionPanel.Section>
              );
            }
            if (request.method === "item/tool/requestUserInput" && request.id !== undefined) {
              return (
                <ActionPanel.Section key={String(request.id)} title="Codex Needs Input">
                  <Action.Push
                    title="Answer Codex"
                    icon={Icon.QuestionMarkCircle}
                    target={
                      <RequestInputForm
                        request={{
                          id: request.id,
                          method: request.method,
                          params: (request.params as Record<string, unknown>) ?? {},
                        }}
                        onSubmit={(answers) => answerAppUserInput(request, answers)}
                      />
                    }
                  />
                </ActionPanel.Section>
              );
            }
            if (request.method === "item/permissions/requestApproval") {
              return (
                <ActionPanel.Section key={String(request.id)} title="Codex Requests Permissions">
                  <Action
                    title="Allow for Turn"
                    icon={Icon.CheckCircle}
                    onAction={() => answerAppPermissions(request, "turn")}
                  />
                  <Action
                    title="Allow for Session"
                    icon={Icon.Shield}
                    onAction={() => answerAppPermissions(request, "session")}
                  />
                  <Action
                    title="Decline Permissions"
                    icon={Icon.XMarkCircle}
                    style={Action.Style.Destructive}
                    onAction={() => answerAppPermissions(request, "decline")}
                  />
                </ActionPanel.Section>
              );
            }
            return null;
          })}

          <ActionPanel.Section title="Thread">
            <Action
              title="Open in Codex App"
              icon={Icon.AppWindow}
              shortcut={Keyboard.Shortcut.Common.OpenWith}
              onAction={() => open(`codex://threads/${thread.id}`)}
            />
            <Action
              title="Refresh"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={() => refresh()}
            />
            <Action.CopyToClipboard title="Copy Thread ID" content={thread.id} />
            <Action.CopyToClipboard
              title="Copy Working Directory"
              content={thread.cwd}
              icon={Icon.Folder}
            />
          </ActionPanel.Section>
        </ActionPanel>
      }
    />
  );
}
