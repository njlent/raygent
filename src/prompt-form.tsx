import { Action, ActionPanel, Form, Icon, Toast, showToast, useNavigation } from "@raycast/api";
import { useState } from "react";

import type { DesktopRequest } from "./codex/types";

export function PromptForm(props: {
  title: string;
  placeholder: string;
  agentName?: string;
  onSubmit: (text: string, attachments: string[]) => Promise<void>;
}) {
  const { pop } = useNavigation();
  const [error, setError] = useState<string>();

  async function submit(values: { prompt: string; attachments: string[] }) {
    const prompt = values.prompt.trim();
    if (!prompt) {
      setError("Write a message first.");
      return;
    }
    setError(undefined);
    const toast = await showToast({ style: Toast.Style.Animated, title: "Sending to Codex…" });
    try {
      await props.onSubmit(prompt, values.attachments ?? []);
      toast.style = Toast.Style.Success;
      toast.title = "Sent to Codex";
      pop();
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Could not send message";
      toast.message = cause instanceof Error ? cause.message : String(cause);
    }
  }

  return (
    <Form
      navigationTitle={props.title}
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Send to Codex" icon={Icon.ArrowRight} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="prompt"
        title="Message"
        placeholder={props.placeholder}
        error={error}
        onChange={() => setError(undefined)}
        autoFocus
      />
      <Form.FilePicker
        id="attachments"
        title="Context"
        allowMultipleSelection
        canChooseDirectories
        canChooseFiles
      />
      <Form.Description
        text={`Local files are shared as context. The message goes to this ${props.agentName ?? "Codex"} thread.`}
      />
    </Form>
  );
}

type Question = {
  id: string;
  header?: string;
  question?: string;
  options?: Array<{ label: string; description?: string }> | null;
};

export function RequestInputForm(props: {
  request: DesktopRequest;
  onSubmit: (answers: Record<string, { answers: string[] }>) => Promise<void>;
}) {
  const { pop } = useNavigation();
  const questions = Array.isArray(props.request.params.questions)
    ? (props.request.params.questions as Question[])
    : [];

  async function submit(values: Record<string, string>) {
    const answers = Object.fromEntries(
      questions.map((question) => [question.id, { answers: [values[question.id] ?? ""] }]),
    );
    const toast = await showToast({ style: Toast.Style.Animated, title: "Answering Codex…" });
    try {
      await props.onSubmit(answers);
      toast.style = Toast.Style.Success;
      toast.title = "Answer sent";
      pop();
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Could not answer Codex";
      toast.message = cause instanceof Error ? cause.message : String(cause);
    }
  }

  return (
    <Form
      navigationTitle="Codex Needs Input"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Answer Codex" icon={Icon.CheckCircle} onSubmit={submit} />
        </ActionPanel>
      }
    >
      {questions.map((question) =>
        question.options?.length ? (
          <Form.Dropdown
            key={question.id}
            id={question.id}
            title={question.header || "Answer"}
            info={question.question}
          >
            {question.options.map((option) => (
              <Form.Dropdown.Item
                key={option.label}
                value={option.label}
                title={option.label}
                icon={Icon.Dot}
              />
            ))}
          </Form.Dropdown>
        ) : (
          <Form.TextArea
            key={question.id}
            id={question.id}
            title={question.header || "Answer"}
            placeholder={question.question}
          />
        ),
      )}
    </Form>
  );
}
