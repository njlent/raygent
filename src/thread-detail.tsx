import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Detail,
  Icon,
  Keyboard,
  List,
  Toast,
  open,
  showHUD,
  showToast,
} from "@raycast/api";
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
  resumeCodexInTerminal,
  sendThreadMessage,
} from "./codex/controller";
import type { AgentSource } from "./agents/source";
import {
  type ChatMessage,
  conversationMessages,
  fileChangeStats,
  hiddenActivityCount,
  messagePreview,
  renderHiddenActivityMarkdown,
  renderMessageMarkdown,
} from "./codex/conversation";
import {
  effectiveStatus,
  latestActiveTurnId,
  pendingDesktopRequests,
  presentStatus,
  requestSummary,
  threadTitle,
} from "./codex/presentation";
import { PromptForm, RequestInputForm } from "./prompt-form";
import { NewTaskForm } from "./new-task-form";
import { exportThreadMarkdown, handoffPrompt } from "./agents/export";
import {
  loadRepositoryContext,
  renderRepositoryMarkdown,
  type RepositoryContext,
} from "./agents/repository";
import { approvalDetails, type ApprovalDetails } from "./codex/approval";
import { APPROVE_ONCE_SHORTCUT, APPROVE_SESSION_SHORTCUT } from "./agents/shortcuts";
import { isWindows } from "./agents/platform";
import { isAgentSourceEnabled } from "./agents/preferences";
import { LOCAL_CODEX_HOST_ID } from "./codex/desktop-ipc-client";

function CodexActivityInspector(props: { thread: CodexThread; live?: LiveThread }) {
  const markdown = useMemo(
    () => renderHiddenActivityMarkdown(props.thread, props.live),
    [props.live, props.thread],
  );
  return (
    <Detail
      navigationTitle="Activity Inspector"
      markdown={markdown}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard title="Copy Activity Report" content={markdown} />
        </ActionPanel>
      }
    />
  );
}

function CodexHandoffTarget(props: {
  thread: CodexThread;
  surface: Extract<AgentSource, "codex-app" | "codex-cli">;
  messages: ChatMessage[];
  repository: RepositoryContext | null | undefined;
  target: "claude" | "opencode-cli";
}) {
  const prompt = useMemo(
    () =>
      handoffPrompt({
        title: threadTitle(props.thread),
        source: props.surface === "codex-app" ? "Codex App" : "Codex CLI",
        cwd: props.thread.cwd,
        messages: props.messages,
        repository: props.repository,
      }),
    [props.messages, props.repository, props.surface, props.thread],
  );
  return (
    <NewTaskForm
      defaults={{
        source: props.target,
        cwd: props.thread.cwd,
        prompt,
        name: `${threadTitle(props.thread)} handoff`,
      }}
    />
  );
}

export function ThreadDetail(props: {
  initialThread: CodexThread;
  initialLive?: LiveThread;
  preferences: Preferences;
  surface?: Extract<AgentSource, "codex-app" | "codex-cli">;
  hostId?: string;
  hostLabel?: string;
}) {
  const surface = props.surface ?? "codex-app";
  const hostId = props.hostId ?? LOCAL_CODEX_HOST_ID;
  const isRemote = hostId !== LOCAL_CODEX_HOST_ID;
  const [thread, setThread] = useState(props.initialThread);
  const [live, setLive] = useState<LiveThread | undefined>(props.initialLive);
  const [clients, setClients] = useState<ControllerClients>();
  const [appRequests, setAppRequests] = useState<AppServerMessage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [draft, setDraft] = useState("");
  const [repository, setRepository] = useState<RepositoryContext | null>();
  const refreshTimer = useRef<NodeJS.Timeout | undefined>(undefined);
  const clientsRef = useRef<ControllerClients | undefined>(undefined);

  const refresh = useCallback(
    async (controller = clientsRef.current) => {
      if (!controller) return;
      if (isRemote) {
        setIsLoading(false);
        return;
      }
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
    [isRemote, thread.id],
  );

  useEffect(() => {
    let active = true;
    let controller: ControllerClients | undefined;
    let onLiveThread: ((next: LiveThread) => void) | undefined;
    let onNotification: ((message: AppServerMessage) => void) | undefined;
    let onServerRequest: ((message: AppServerMessage) => void) | undefined;
    let releaseFollow: (() => void) | undefined;

    void connectController(props.preferences, { connectDesktop: surface === "codex-app" })
      .then(async (connected) => {
        if (!active) return;
        controller = connected;
        clientsRef.current = connected;
        setClients(connected);
        if (surface === "codex-app") releaseFollow = connected.desktop?.follow(thread.id, hostId);
        onLiveThread = (next: LiveThread) => {
          if (next.threadId === thread.id && next.hostId === hostId) {
            setLive(next);
            setLoadError(undefined);
            setIsLoading(false);
          }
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
        if (!isRemote) {
          connected.appServer.on("notification", onNotification);
          connected.appServer.on("serverRequest", onServerRequest);
        }
        if (isRemote && !connected.desktop) {
          setLoadError("Open ChatGPT to connect this remote host.");
        }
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
      releaseFollow?.();
    };
  }, [hostId, isRemote, props.preferences, refresh, surface, thread.id]);

  useEffect(() => {
    if (!clients || live || thread.status.type !== "active") return;
    const timer = setInterval(() => void refresh(), 1_500);
    return () => clearInterval(timer);
  }, [clients, live, refresh, thread.status.type]);

  useEffect(() => {
    if (isRemote) {
      setRepository(null);
      return;
    }
    let active = true;
    void loadRepositoryContext(thread.cwd).then((value) => active && setRepository(value));
    return () => {
      active = false;
    };
  }, [isRemote, thread.cwd, thread.updatedAt]);

  const currentStatus = effectiveStatus(
    thread,
    live,
    surface === "codex-app" ? props.initialThread.status : undefined,
  );
  const status = presentStatus(currentStatus);
  const working = currentStatus.type === "active";
  const desktopRequests = pendingDesktopRequests(live);
  const visibleDesktopApprovals = desktopRequests.filter(
    (request) =>
      isApprovalRequest(request) || request.method === "item/permissions/requestApproval",
  );
  const visibleAppApprovals = appRequests.filter(
    (request) =>
      request.method === "item/commandExecution/requestApproval" ||
      request.method === "item/fileChange/requestApproval" ||
      request.method === "item/permissions/requestApproval",
  );
  const hasVisibleApproval = visibleDesktopApprovals.length + visibleAppApprovals.length > 0;
  const activeTurnId = latestActiveTurnId(thread, live);
  const messages = useMemo(() => conversationMessages(thread, live), [thread, live]);
  const hiddenCount = useMemo(() => hiddenActivityCount(thread, live), [thread, live]);
  const latestMessageId = messages[0]?.id;
  const model = live?.state.latestModel;
  const latestAssistant = messages.find((message) => message.role === "assistant");

  function exportOptions() {
    return {
      title: threadTitle(thread),
      source: isRemote ? "Codex Remote" : surface === "codex-app" ? "Codex App" : "Codex CLI",
      cwd: thread.cwd,
      messages,
      repository,
    };
  }

  async function copyThreadMarkdown() {
    await Clipboard.copy(exportThreadMarkdown(exportOptions()));
    await showHUD("Copied thread Markdown");
  }

  async function copyHandoffPrompt() {
    await Clipboard.copy(handoffPrompt(exportOptions()));
    await showHUD("Copied handoff prompt");
  }

  async function sendMessage(text: string, attachments: string[] = []) {
    if (!clients) throw new Error("Codex connection is not ready");
    await sendThreadMessage(clients, thread.id, text, attachments, hostId);
    await refresh(clients);
  }

  async function sendDraft() {
    const text = draft.trim();
    if (!text) {
      await showToast({ style: Toast.Style.Failure, title: "Write a message first" });
      return;
    }
    const toast = await showToast({ style: Toast.Style.Animated, title: "Sending to Codex…" });
    setDraft("");
    try {
      await sendMessage(text);
      toast.style = Toast.Style.Success;
      toast.title = working ? "Steering sent" : "Message sent";
    } catch (cause) {
      setDraft(text);
      toast.style = Toast.Style.Failure;
      toast.title = "Could not send message";
      toast.message = cause instanceof Error ? cause.message : String(cause);
    }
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

  async function openSource() {
    if (surface === "codex-app") {
      await open(`codex://threads/${thread.id}`);
      return;
    }
    try {
      await resumeCodexInTerminal(thread, props.preferences);
    } catch (cause) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Could not open Codex CLI",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  async function answerDesktopApproval(
    request: DesktopRequest,
    decision: "accept" | "acceptForSession" | "decline",
  ) {
    if (!clients?.desktop || !isApprovalRequest(request)) return;
    const kind = request.method.includes("commandExecution") ? "command" : "file";
    await clients.desktop.answerApproval(thread.id, request.id, kind, decision, hostId);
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
    await clients.desktop.answerPermissions(
      thread.id,
      request.id,
      {
        permissions,
        scope: scope === "session" ? "session" : "turn",
      },
      hostId,
    );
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

  function actions() {
    return (
      <ActionPanel>
        <ActionPanel.Section title="Chat">
          {draft.trim() ? (
            <Action
              title={working ? "Steer Codex" : "Send Message"}
              icon={Icon.ArrowRight}
              onAction={sendDraft}
            />
          ) : (
            <Action.Push
              title={working ? "Steer Codex" : "Write Message"}
              icon={Icon.Message}
              target={
                <PromptForm
                  agentName="Codex"
                  title={working ? "Steer Codex" : "Send Message"}
                  placeholder={
                    working ? "Add context or redirect the current turn…" : "Ask Codex to continue…"
                  }
                  onSubmit={sendMessage}
                />
              }
            />
          )}
          <Action.Push
            title="Open Multiline Composer"
            icon={Icon.Text}
            target={
              <PromptForm
                agentName="Codex"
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
                shortcut={APPROVE_ONCE_SHORTCUT}
                onAction={() => answerDesktopApproval(request, "accept")}
              />
              <Action
                title="Approve for Session"
                icon={Icon.Shield}
                shortcut={APPROVE_SESSION_SHORTCUT}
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
                shortcut={APPROVE_ONCE_SHORTCUT}
                onAction={() => answerDesktopPermissions(request, "turn")}
              />
              <Action
                title="Allow for Session"
                icon={Icon.Shield}
                shortcut={APPROVE_SESSION_SHORTCUT}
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
                      clients.desktop!.answerUserInput(thread.id, request.id, answers, hostId)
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
                  shortcut={APPROVE_ONCE_SHORTCUT}
                  onAction={() => answerAppApproval(request, "accept")}
                />
                <Action
                  title="Approve for Session"
                  icon={Icon.Shield}
                  shortcut={APPROVE_SESSION_SHORTCUT}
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
                  shortcut={APPROVE_ONCE_SHORTCUT}
                  onAction={() => answerAppPermissions(request, "turn")}
                />
                <Action
                  title="Allow for Session"
                  icon={Icon.Shield}
                  shortcut={APPROVE_SESSION_SHORTCUT}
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
          {hiddenCount ? (
            <Action.Push
              title={`Inspect Activity (${hiddenCount})`}
              icon={Icon.Eye}
              target={<CodexActivityInspector thread={thread} live={live} />}
            />
          ) : null}
          <Action
            title={
              isRemote
                ? "Open in ChatGPT"
                : surface === "codex-app"
                  ? "Open in Codex App"
                  : "Resume in Terminal"
            }
            icon={surface === "codex-app" ? Icon.AppWindow : Icon.Terminal}
            shortcut={Keyboard.Shortcut.Common.OpenWith}
            onAction={openSource}
          />
          {!isRemote ? (
            <Action
              title="Refresh"
              icon={Icon.ArrowClockwise}
              shortcut={Keyboard.Shortcut.Common.Refresh}
              onAction={() => refresh()}
            />
          ) : null}
          {repository ? (
            <Action.Push
              title="View Repository Context"
              icon={Icon.CodeBlock}
              target={
                <Detail
                  navigationTitle="Repository Context"
                  markdown={renderRepositoryMarkdown(repository)}
                />
              }
            />
          ) : null}
          {!isRemote ? (
            <Action.ShowInFinder
              title={isWindows ? "Show Project in File Explorer" : "Show Project in Finder"}
              path={thread.cwd}
            />
          ) : null}
          {repository?.remoteUrl ? (
            <Action
              title="Open Repository Remote"
              icon={Icon.Globe}
              onAction={() => open(repository.remoteUrl!)}
            />
          ) : null}
          <Action.CopyToClipboard title="Copy Thread ID" content={thread.id} />
          <Action.CopyToClipboard
            title="Copy Working Directory"
            content={thread.cwd}
            icon={Icon.Folder}
          />
        </ActionPanel.Section>
        <ActionPanel.Section title="Export and Handoff">
          {!isRemote && isAgentSourceEnabled(props.preferences, "claude-code") ? (
            <Action.Push
              title="Hand off to Claude Code"
              icon="claude.svg"
              target={
                <CodexHandoffTarget
                  thread={thread}
                  surface={surface}
                  messages={messages}
                  repository={repository}
                  target="claude"
                />
              }
            />
          ) : null}
          {!isRemote && isAgentSourceEnabled(props.preferences, "opencode") ? (
            <Action.Push
              title="Hand off to OpenCode"
              icon="opencode.png"
              target={
                <CodexHandoffTarget
                  thread={thread}
                  surface={surface}
                  messages={messages}
                  repository={repository}
                  target="opencode-cli"
                />
              }
            />
          ) : null}
          {latestAssistant ? (
            <Action.CopyToClipboard
              title="Copy Latest Codex Response"
              content={latestAssistant.text}
            />
          ) : null}
          <Action
            title="Copy Thread as Markdown"
            icon={Icon.Clipboard}
            onAction={copyThreadMarkdown}
          />
          <Action title="Copy Handoff Prompt" icon={Icon.Clipboard} onAction={copyHandoffPrompt} />
        </ActionPanel.Section>
      </ActionPanel>
    );
  }

  function detailMetadata(turnId?: string, approval?: ApprovalDetails) {
    const changes = fileChangeStats(thread, live, turnId);
    return (
      <List.Item.Detail.Metadata>
        <List.Item.Detail.Metadata.TagList title="State">
          <List.Item.Detail.Metadata.TagList.Item text={status.label} color={status.color} />
        </List.Item.Detail.Metadata.TagList>
        {changes.files ? (
          <List.Item.Detail.Metadata.TagList title="Changes">
            <List.Item.Detail.Metadata.TagList.Item
              text={`${changes.files} file${changes.files === 1 ? "" : "s"} changed`}
              color={Color.SecondaryText}
            />
            <List.Item.Detail.Metadata.TagList.Item
              text={`+${changes.additions}`}
              color={Color.Green}
            />
            <List.Item.Detail.Metadata.TagList.Item
              text={`−${changes.deletions}`}
              color={Color.Red}
            />
          </List.Item.Detail.Metadata.TagList>
        ) : null}
        <List.Item.Detail.Metadata.Separator />
        {approval ? (
          <>
            <List.Item.Detail.Metadata.Label
              title="Approval"
              text={approval.kind}
              icon={Icon.ExclamationMark}
            />
            <List.Item.Detail.Metadata.Label title="Request" text={approval.summary} />
            {approval.reason ? (
              <List.Item.Detail.Metadata.Label title="Reason" text={approval.reason} />
            ) : null}
            {approval.cwd ? (
              <List.Item.Detail.Metadata.Label
                title="Requested CWD"
                text={approval.cwd}
                icon={Icon.Folder}
              />
            ) : null}
            {approval.grantRoot ? (
              <List.Item.Detail.Metadata.Label
                title="Write Root"
                text={approval.grantRoot}
                icon={Icon.Folder}
              />
            ) : null}
            {approval.environment ? (
              <List.Item.Detail.Metadata.Label title="Environment" text={approval.environment} />
            ) : null}
            <List.Item.Detail.Metadata.Label title="Approval Source" text={approval.source} />
            <List.Item.Detail.Metadata.Separator />
          </>
        ) : null}
        <List.Item.Detail.Metadata.Label title="Project" text={thread.cwd} icon={Icon.Folder} />
        {props.hostLabel ? (
          <List.Item.Detail.Metadata.Label
            title="Host"
            text={props.hostLabel}
            icon={Icon.Network}
          />
        ) : null}
        {repository ? (
          <List.Item.Detail.Metadata.Label
            title="Git"
            text={`${repository.branch} · ${repository.dirty ? "changed" : "clean"}`}
            icon={Icon.Code}
          />
        ) : null}
        {typeof model === "string" ? (
          <List.Item.Detail.Metadata.Label title="Model" text={model} icon={Icon.Stars} />
        ) : null}
        <List.Item.Detail.Metadata.Label
          title="Updated"
          text={new Date(thread.updatedAt * 1_000).toLocaleString()}
          icon={Icon.Clock}
        />
        {hiddenCount ? (
          <List.Item.Detail.Metadata.Label
            title="Activity"
            text={`${hiddenCount} hidden event${hiddenCount === 1 ? "" : "s"}`}
            icon={Icon.EyeDisabled}
          />
        ) : null}
        <List.Item.Detail.Metadata.Label
          title="Transport"
          text={
            surface === "codex-cli"
              ? "Codex CLI · app-server"
              : isRemote
                ? live
                  ? "ChatGPT remote · live"
                  : "ChatGPT remote · catalog"
                : live
                  ? "Codex desktop · live"
                  : "Codex app-server"
          }
          icon={live ? Icon.Bolt : Icon.Terminal}
        />
        {thread.archived ? (
          <List.Item.Detail.Metadata.Label title="History" text="Archived" icon={Icon.Box} />
        ) : null}
        {loadError ? (
          <List.Item.Detail.Metadata.Label
            title="Connection"
            text={loadError}
            icon={Icon.Warning}
          />
        ) : null}
      </List.Item.Detail.Metadata>
    );
  }

  return (
    <List
      navigationTitle={threadTitle(thread)}
      isLoading={isLoading}
      isShowingDetail
      filtering={false}
      searchText={draft}
      onSearchTextChange={setDraft}
      searchBarPlaceholder={
        hasVisibleApproval && !draft
          ? "Approval required · select the request below"
          : working
            ? "Steer Codex…  ↵ send"
            : "Message Codex…  ↵ send"
      }
      actions={actions()}
    >
      {visibleDesktopApprovals.map((request) => {
        const permissions = request.method === "item/permissions/requestApproval";
        const details = approvalDetails(request.method, request.params, "Codex App");
        return (
          <List.Item
            key={`desktop-approval:${String(request.id)}`}
            id={`desktop-approval:${String(request.id)}`}
            title={details.summary}
            subtitle="Approval required · Codex App"
            icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
            accessories={[{ tag: { value: "Approve", color: Color.Orange } }]}
            detail={
              <List.Item.Detail
                markdown={details.markdown}
                metadata={detailMetadata(details.turnId ?? activeTurnId ?? undefined, details)}
              />
            }
            actions={
              <ActionPanel>
                <ActionPanel.Section title={details.summary}>
                  <Action
                    title={permissions ? "Allow for Turn" : "Approve Once"}
                    icon={Icon.CheckCircle}
                    onAction={() =>
                      permissions
                        ? answerDesktopPermissions(request, "turn")
                        : answerDesktopApproval(request, "accept")
                    }
                  />
                  <Action
                    title={permissions ? "Allow for Session" : "Approve for Session"}
                    icon={Icon.Shield}
                    onAction={() =>
                      permissions
                        ? answerDesktopPermissions(request, "session")
                        : answerDesktopApproval(request, "acceptForSession")
                    }
                  />
                  <Action
                    title="Decline"
                    icon={Icon.XMarkCircle}
                    style={Action.Style.Destructive}
                    onAction={() =>
                      permissions
                        ? answerDesktopPermissions(request, "decline")
                        : answerDesktopApproval(request, "decline")
                    }
                  />
                </ActionPanel.Section>
              </ActionPanel>
            }
          />
        );
      })}
      {visibleAppApprovals.map((request) => {
        const permissions = request.method === "item/permissions/requestApproval";
        const params =
          request.params && typeof request.params === "object"
            ? (request.params as Record<string, unknown>)
            : {};
        const details = approvalDetails(request.method ?? "approval", params, "Codex app-server");
        return (
          <List.Item
            key={`app-approval:${String(request.id)}`}
            id={`app-approval:${String(request.id)}`}
            title={details.summary}
            subtitle="Approval required · Codex app-server"
            icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
            accessories={[{ tag: { value: "Approve", color: Color.Orange } }]}
            detail={
              <List.Item.Detail
                markdown={details.markdown}
                metadata={detailMetadata(details.turnId ?? activeTurnId ?? undefined, details)}
              />
            }
            actions={
              <ActionPanel>
                <ActionPanel.Section title={details.summary}>
                  <Action
                    title={permissions ? "Allow for Turn" : "Approve Once"}
                    icon={Icon.CheckCircle}
                    onAction={() =>
                      permissions
                        ? answerAppPermissions(request, "turn")
                        : answerAppApproval(request, "accept")
                    }
                  />
                  <Action
                    title={permissions ? "Allow for Session" : "Approve for Session"}
                    icon={Icon.Shield}
                    onAction={() =>
                      permissions
                        ? answerAppPermissions(request, "session")
                        : answerAppApproval(request, "acceptForSession")
                    }
                  />
                  <Action
                    title="Decline"
                    icon={Icon.XMarkCircle}
                    style={Action.Style.Destructive}
                    onAction={() =>
                      permissions
                        ? answerAppPermissions(request, "decline")
                        : answerAppApproval(request, "decline")
                    }
                  />
                </ActionPanel.Section>
              </ActionPanel>
            }
          />
        );
      })}
      {messages.length ? (
        messages.map((message) => (
          <List.Item
            key={message.id}
            id={message.id}
            title={{ value: messagePreview(message), tooltip: message.text }}
            subtitle={message.label}
            icon={{
              source: message.role === "user" ? Icon.PersonCircle : Icon.Stars,
              tintColor: message.role === "user" ? Color.SecondaryText : Color.Blue,
            }}
            accessories={
              message.id === latestMessageId && working
                ? [
                    {
                      icon: { source: Icon.CircleProgress, tintColor: Color.Green },
                      tooltip: "Working",
                    },
                  ]
                : message.startedAt
                  ? [{ date: new Date(message.startedAt * 1_000), tooltip: "Turn started" }]
                  : []
            }
            detail={
              <List.Item.Detail
                markdown={renderMessageMarkdown(message, loadError)}
                metadata={detailMetadata(message.turnId)}
              />
            }
            actions={actions()}
          />
        ))
      ) : (
        <List.EmptyView
          title={isRemote ? "Remote Thread Catalog" : "No Messages Yet"}
          description={
            isRemote
              ? `Open ChatGPT and connect ${props.hostLabel ?? "the remote host"} to load messages and control this thread.`
              : "Type a message above, then press Return to start chatting with Codex."
          }
          icon={isRemote ? Icon.Network : Icon.Message}
          actions={actions()}
        />
      )}
    </List>
  );
}
