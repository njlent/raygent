import {
  Action,
  ActionPanel,
  Form,
  Icon,
  Toast,
  closeMainWindow,
  getPreferenceValues,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useState } from "react";

import { connectController, startCodexTask } from "./codex/controller";
import type { NewTaskOptions, Preferences } from "./codex/types";
import { runClaudeNewTask } from "./claude/runner";

export type CreatedTask = { source: NewTaskOptions["source"]; id: string; cwd: string };

export function NewTaskForm(props: {
  onCreated?: (task: CreatedTask) => Promise<void> | void;
  defaults?: Partial<Pick<NewTaskOptions, "source" | "cwd" | "prompt" | "name">>;
  closeAfterCreate?: "pop" | "window";
}) {
  const preferences = getPreferenceValues<Preferences>();
  const { pop } = useNavigation();
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  async function submit(values: {
    source: NewTaskOptions["source"];
    cwd: string[];
    prompt: string;
    attachments: string[];
    model: string;
    name: string;
  }) {
    const cwd = values.cwd?.[0];
    const prompt = values.prompt?.trim();
    const nextErrors = {
      cwd: cwd ? undefined : "Choose a project directory.",
      prompt: prompt ? undefined : "Write a task first.",
    };
    setErrors(nextErrors);
    if (!cwd || !prompt) return;

    const toast = await showToast({ style: Toast.Style.Animated, title: "Starting agent task…" });
    try {
      let id: string;
      if (values.source === "codex") {
        const clients = await connectController(preferences);
        const thread = await startCodexTask(clients, {
          cwd,
          prompt,
          attachments: values.attachments ?? [],
          model: values.model,
          name: values.name,
        });
        id = thread.id;
      } else {
        const created = await runClaudeNewTask(
          {
            cwd,
            prompt,
            attachments: values.attachments ?? [],
            model: values.model,
            name: values.name,
          },
          preferences,
        );
        id = created.sessionId;
        void created.run.done.catch(async (cause) => {
          await showToast({
            style: Toast.Style.Failure,
            title: "Claude task failed",
            message: cause instanceof Error ? cause.message : String(cause),
          });
        });
      }
      toast.style = Toast.Style.Success;
      toast.title = values.source === "codex" ? "Codex task started" : "Claude task started";
      await props.onCreated?.({ source: values.source, id, cwd });
      if (props.closeAfterCreate === "window") await closeMainWindow();
      else pop();
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Could not start task";
      toast.message = cause instanceof Error ? cause.message : String(cause);
    }
  }

  return (
    <Form
      navigationTitle="New Agent Task"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Start Task" icon={Icon.Play} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.Dropdown id="source" title="Agent" defaultValue={props.defaults?.source ?? "codex"}>
        <Form.Dropdown.Item value="codex" title="Codex" icon="codex.png" />
        <Form.Dropdown.Item value="claude" title="Claude Code" icon="claude.svg" />
      </Form.Dropdown>
      <Form.FilePicker
        id="cwd"
        title="Project"
        allowMultipleSelection={false}
        canChooseDirectories
        canChooseFiles={false}
        defaultValue={props.defaults?.cwd ? [props.defaults.cwd] : undefined}
        error={errors.cwd}
        onChange={() => setErrors((current) => ({ ...current, cwd: undefined }))}
      />
      <Form.TextArea
        id="prompt"
        title="Task"
        placeholder="What should the agent do?"
        defaultValue={props.defaults?.prompt}
        autoFocus
        error={errors.prompt}
        onChange={() => setErrors((current) => ({ ...current, prompt: undefined }))}
      />
      <Form.FilePicker
        id="attachments"
        title="Context"
        allowMultipleSelection
        canChooseDirectories
        canChooseFiles
      />
      <Form.TextField
        id="name"
        title="Name"
        placeholder="Optional task name"
        defaultValue={props.defaults?.name}
      />
      <Form.TextField id="model" title="Model" placeholder="Optional model override" />
      <Form.Description text="Codex receives native local-image and file mentions. Claude receives local paths as task context." />
    </Form>
  );
}
