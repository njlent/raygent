import {
  Action,
  ActionPanel,
  Color,
  Detail,
  Icon,
  Keyboard,
  List,
  Toast,
  showToast,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Preferences } from "../codex/types";
import { PromptForm } from "../prompt-form";
import { claudeFileStats, loadClaudeThread, renderClaudeActivity } from "./history";
import { getClaudeRun, resumeClaudeInTerminal, runClaudeTurn, type ClaudeRun } from "./runner";
import type { ClaudeThread } from "./types";
import { messagePreview } from "../codex/conversation";
import { presentStatus } from "../codex/presentation";

export function ClaudeThreadDetail(props: {
  initialThread: ClaudeThread;
  preferences: Preferences;
}) {
  const [thread, setThread] = useState(props.initialThread);
  const [draft, setDraft] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string>();
  const runRef = useRef<ClaudeRun | undefined>(getClaudeRun(props.initialThread.id));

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

  const status = presentStatus(thread.status);
  const working = thread.status.type === "active";
  const hiddenMarkdown = useMemo(() => renderClaudeActivity(thread), [thread]);

  async function sendMessage(text: string) {
    if (working && !runRef.current) {
      throw new Error("This Claude Code session is active outside raygent. Resume it in Terminal.");
    }
    if (runRef.current) throw new Error("Claude Code is already working on this session.");
    const run = await runClaudeTurn(thread, text, props.preferences);
    runRef.current = run;
    setThread((current) => ({ ...current, status: { type: "active", activeFlags: [] } }));
    try {
      await run.done;
    } finally {
      runRef.current = undefined;
      await refresh();
    }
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
      toast.title = "Claude finished";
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
          {!working && draft.trim() ? (
            <Action title="Send Message" icon={Icon.ArrowRight} onAction={sendDraft} />
          ) : !working ? (
            <Action.Push
              title="Write Message"
              icon={Icon.Message}
              target={
                <PromptForm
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
              title={`View Hidden Activity (${thread.activities.length})`}
              icon={Icon.Eye}
              target={<Detail navigationTitle="Hidden Activity" markdown={hiddenMarkdown} />}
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
          <Action.CopyToClipboard title="Copy Session ID" content={thread.id} />
          <Action.CopyToClipboard
            title="Copy Working Directory"
            content={thread.cwd}
            icon={Icon.Folder}
          />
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
        working ? "Claude is active — resume in Terminal" : "Message Claude…  ↵ send"
      }
      actions={actions()}
    >
      {thread.messages.length ? (
        thread.messages.map((message) => (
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
