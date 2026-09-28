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
  showHUD,
  showToast,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Preferences } from "../codex/types";
import { PromptForm } from "../prompt-form";
import {
  claudeFileStats,
  loadClaudeThread,
  renderClaudeActivity,
  subscribeClaudeHistory,
} from "./history";
import { getClaudeRun, resumeClaudeInTerminal, runClaudeTurn, type ClaudeRun } from "./runner";
import { isWindows } from "../agents/platform";
import type { ClaudeThread } from "./types";
import { messagePreview } from "../codex/conversation";
import { presentStatus } from "../codex/presentation";
import { NewTaskForm } from "../new-task-form";
import { exportThreadMarkdown, handoffPrompt } from "../agents/export";
import {
  loadRepositoryContext,
  renderRepositoryMarkdown,
  type RepositoryContext,
} from "../agents/repository";
import { isAgentSourceEnabled } from "../agents/preferences";
import { shouldOpenClaudeInTerminal } from "../agents/attention";

function ClaudeActivityInspector(props: { thread: ClaudeThread }) {
  const markdown = useMemo(() => renderClaudeActivity(props.thread), [props.thread]);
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

function ClaudeHandoffTarget(props: {
  thread: ClaudeThread;
  repository: RepositoryContext | null | undefined;
  target: "codex-app" | "codex-cli" | "opencode-cli";
}) {
  const prompt = useMemo(
    () =>
      handoffPrompt({
        title: props.thread.title,
        source: "Claude Code",
        cwd: props.thread.cwd,
        messages: props.thread.messages,
        repository: props.repository,
      }),
    [props.repository, props.thread],
  );
  return (
    <NewTaskForm
      defaults={{
        source: props.target,
        cwd: props.thread.cwd,
        prompt,
        name: `${props.thread.title} handoff`,
      }}
    />
  );
}

export function ClaudeThreadDetail(props: {
  initialThread: ClaudeThread;
  preferences: Preferences;
}) {
  const [thread, setThread] = useState(props.initialThread);
  const [draft, setDraft] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const [streamText, setStreamText] = useState("");
  const [repository, setRepository] = useState<RepositoryContext | null>();
  const runRef = useRef<ClaudeRun | undefined>(getClaudeRun(props.initialThread.id));
  const streamReleaseRef = useRef<(() => void) | undefined>(undefined);

  const refresh = useCallback(async () => {
    try {
      setThread(await loadClaudeThread(thread.filePath));
      setLoadError(undefined);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setIsLoading(false);
    }
  }, [thread.filePath]);

  useEffect(() => {
    const timer = setInterval(() => {
      runRef.current = getClaudeRun(thread.id);
      void refresh();
    }, 1_500);
    return () => clearInterval(timer);
  }, [refresh, thread.id]);

  useEffect(() => subscribeClaudeHistory(() => void refresh()), [refresh]);

  useEffect(() => {
    let active = true;
    void loadRepositoryContext(thread.cwd).then((value) => active && setRepository(value));
    return () => {
      active = false;
    };
  }, [thread.cwd, thread.updatedAt]);

  useEffect(() => {
    const run = getClaudeRun(thread.id);
    if (!run) return;
    runRef.current = run;
    streamReleaseRef.current = run.subscribe(setStreamText);
    return () => streamReleaseRef.current?.();
  }, [thread.id]);

  const status = presentStatus(thread.status);
  const working = thread.status.type === "active";
  const locked = working || thread.openElsewhere;
  const reviewInTerminal = shouldOpenClaudeInTerminal("claude-code", thread.status);
  const latestAssistant = thread.messages.find((message) => message.role === "assistant");

  function exportOptions() {
    return {
      title: thread.title,
      source: "Claude Code",
      cwd: thread.cwd,
      messages: thread.messages,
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
    if (locked && !runRef.current) {
      throw new Error("This Claude Code session is open outside raygent. Resume it in Terminal.");
    }
    if (runRef.current) throw new Error("Claude Code is already working on this session.");
    const context = attachments.length
      ? `\n\nLocal context files:\n${attachments.map((path) => `- ${path}`).join("\n")}`
      : "";
    const run = await runClaudeTurn(thread, `${text}${context}`, props.preferences);
    runRef.current = run;
    streamReleaseRef.current?.();
    streamReleaseRef.current = run.subscribe(setStreamText);
    setThread((current) => ({ ...current, status: { type: "active", activeFlags: [] } }));
    void run.done
      .catch(async (cause) => {
        await showToast({
          style: Toast.Style.Failure,
          title: "Claude Code failed",
          message: cause instanceof Error ? cause.message : String(cause),
        });
      })
      .finally(async () => {
        runRef.current = undefined;
        streamReleaseRef.current?.();
        streamReleaseRef.current = undefined;
        await refresh();
        setStreamText("");
      });
  }

  async function sendDraft() {
    const text = draft.trim();
    if (!text) {
      await showToast({ style: Toast.Style.Failure, title: "Write a message first" });
      return;
    }
    const toast = await showToast({ style: Toast.Style.Animated, title: "Sending to Claude…" });
    setDraft("");
    try {
      await sendMessage(text);
      toast.style = Toast.Style.Success;
      toast.title = "Claude started";
    } catch (cause) {
      setDraft(text);
      toast.style = Toast.Style.Failure;
      toast.title = "Claude Code failed";
      toast.message = cause instanceof Error ? cause.message : String(cause);
    }
  }

  async function openTerminal() {
    try {
      await resumeClaudeInTerminal(thread, props.preferences);
    } catch (cause) {
      await showToast({
        style: Toast.Style.Failure,
        title: "Could not open Claude Code",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  function actions() {
    return (
      <ActionPanel>
        <ActionPanel.Section title="Chat">
          {reviewInTerminal ? (
            <Action
              title="Review Request in Terminal"
              icon={Icon.Terminal}
              onAction={openTerminal}
            />
          ) : !locked && draft.trim() ? (
            <Action title="Send Message" icon={Icon.ArrowRight} onAction={sendDraft} />
          ) : !locked ? (
            <Action.Push
              title="Write Message"
              icon={Icon.Message}
              target={
                <PromptForm
                  agentName="Claude Code"
                  title="Message Claude Code"
                  placeholder="Ask Claude to continue…"
                  onSubmit={sendMessage}
                />
              }
            />
          ) : null}
          {runRef.current ? (
            <Action
              title="Stop Claude"
              icon={Icon.Stop}
              style={Action.Style.Destructive}
              onAction={() => runRef.current?.stop()}
            />
          ) : null}
        </ActionPanel.Section>
        <ActionPanel.Section title="Session">
          {thread.activities.length ? (
            <Action.Push
              title={`Inspect Activity (${thread.activities.length})`}
              icon={Icon.Eye}
              target={<ClaudeActivityInspector thread={thread} />}
            />
          ) : null}
          <Action
            title="Resume in Terminal"
            icon={Icon.Terminal}
            shortcut={Keyboard.Shortcut.Common.OpenWith}
            onAction={openTerminal}
          />
          <Action
            title="Refresh"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={refresh}
          />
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
          {repository?.remoteUrl ? (
            <Action.OpenInBrowser title="Open Repository Remote" url={repository.remoteUrl} />
          ) : null}
          <Action.ShowInFinder
            title={isWindows ? "Show Project in File Explorer" : "Show Project in Finder"}
            path={thread.cwd}
          />
          <Action.CopyToClipboard title="Copy Session ID" content={thread.id} />
          <Action.CopyToClipboard
            title="Copy Working Directory"
            content={thread.cwd}
            icon={Icon.Folder}
          />
        </ActionPanel.Section>
        <ActionPanel.Section title="Export and Handoff">
          {isAgentSourceEnabled(props.preferences, "codex-app") ||
          isAgentSourceEnabled(props.preferences, "codex-cli") ? (
            <Action.Push
              title="Hand off to Codex"
              icon="codex.png"
              target={
                <ClaudeHandoffTarget
                  thread={thread}
                  repository={repository}
                  target={
                    isAgentSourceEnabled(props.preferences, "codex-app") ? "codex-app" : "codex-cli"
                  }
                />
              }
            />
          ) : null}
          {isAgentSourceEnabled(props.preferences, "opencode") ? (
            <Action.Push
              title="Hand off to OpenCode"
              icon="opencode.png"
              target={
                <ClaudeHandoffTarget
                  thread={thread}
                  repository={repository}
                  target="opencode-cli"
                />
              }
            />
          ) : null}
          {latestAssistant ? (
            <Action.CopyToClipboard
              title="Copy Latest Claude Response"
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

  function metadata(turnId: string) {
    const changes = claudeFileStats(thread, turnId);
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
            {changes.lineCountsKnown ? (
              <>
                <List.Item.Detail.Metadata.TagList.Item
                  text={`+${changes.additions}`}
                  color={Color.Green}
                />
                <List.Item.Detail.Metadata.TagList.Item
                  text={`−${changes.deletions}`}
                  color={Color.Red}
                />
              </>
            ) : (
              <List.Item.Detail.Metadata.TagList.Item
                text="line totals unavailable"
                color={Color.SecondaryText}
              />
            )}
          </List.Item.Detail.Metadata.TagList>
        ) : null}
        <List.Item.Detail.Metadata.Separator />
        <List.Item.Detail.Metadata.Label title="Project" text={thread.cwd} icon={Icon.Folder} />
        {repository ? (
          <List.Item.Detail.Metadata.Label
            title="Git"
            text={`${repository.branch} · ${repository.dirty ? "changed" : "clean"}`}
            icon={Icon.Code}
          />
        ) : null}
        {thread.model ? (
          <List.Item.Detail.Metadata.Label title="Model" text={thread.model} icon={Icon.Stars} />
        ) : null}
        <List.Item.Detail.Metadata.Label
          title="Updated"
          text={new Date(thread.updatedAt * 1_000).toLocaleString()}
          icon={Icon.Clock}
        />
        <List.Item.Detail.Metadata.Label
          title="Activity"
          text={`${thread.activities.length} hidden event${thread.activities.length === 1 ? "" : "s"}`}
          icon={Icon.EyeDisabled}
        />
        <List.Item.Detail.Metadata.Label
          title="Transport"
          text="Claude Code · local history"
          icon={Icon.Terminal}
        />
        {loadError ? (
          <List.Item.Detail.Metadata.Label title="History" text={loadError} icon={Icon.Warning} />
        ) : null}
      </List.Item.Detail.Metadata>
    );
  }

  return (
    <List
      navigationTitle={thread.title}
      isLoading={isLoading}
      isShowingDetail
      filtering={false}
      searchText={draft}
      onSearchTextChange={setDraft}
      searchBarPlaceholder={
        working
          ? "Claude is active — resume in Terminal"
          : thread.openElsewhere
            ? "Claude is open in Terminal — resume to jump there"
            : "Message Claude…  ↵ send"
      }
      actions={actions()}
    >
      {thread.messages.length || streamText ? (
        [
          ...(streamText
            ? [
                {
                  id: `${thread.id}:stream`,
                  turnId: `${thread.id}:stream`,
                  role: "assistant" as const,
                  label: "Claude · live",
                  text: streamText,
                  timestamp: null,
                },
              ]
            : []),
          ...thread.messages,
        ].map((message) => (
          <List.Item
            key={message.id}
            id={message.id}
            title={{ value: messagePreview(message), tooltip: message.text }}
            subtitle={message.label}
            icon={{
              source: message.role === "user" ? Icon.PersonCircle : "claude.svg",
              tintColor: message.role === "user" ? Color.SecondaryText : undefined,
            }}
            accessories={
              message.timestamp
                ? [{ date: new Date(message.timestamp * 1_000), tooltip: "Message time" }]
                : []
            }
            detail={
              <List.Item.Detail
                markdown={[loadError ? `> ⚠️ ${loadError}` : null, message.text]
                  .filter(Boolean)
                  .join("\n\n")}
                metadata={metadata(message.turnId)}
              />
            }
            actions={actions()}
          />
        ))
      ) : (
        <List.EmptyView
          title="No Messages Loaded"
          description="Resume this session in Terminal or send a new message from raygent."
          icon={Icon.Message}
          actions={actions()}
        />
      )}
    </List>
  );
}
