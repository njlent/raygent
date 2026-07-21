import {
  Action,
  ActionPanel,
  Alert,
  Detail,
  Form,
  Icon,
  Keyboard,
  Toast,
  closeMainWindow,
  confirmAlert,
  getPreferenceValues,
  openExtensionPreferences,
  showToast,
  useNavigation,
} from "@raycast/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { discoverCodexCapabilities, startCodexTask } from "./codex/controller";
import type {
  HarnessCapabilities,
  NewTaskOptions,
  NewTaskSource,
  Preferences,
} from "./codex/types";
import { discoverClaudeCapabilities, runClaudeNewTask } from "./claude/runner";
import {
  discoverOpenCodeCapabilities,
  openOpenCodeApp,
  runOpenCodeNewTask,
} from "./opencode/runner";
import { isWindows } from "./agents/platform";
import { enabledNewTaskSources, isNewTaskSourceEnabled } from "./agents/preferences";

const DEFAULT_VALUE = "__harness_default__";
const EMPTY_CAPABILITIES: HarnessCapabilities = { models: [], permissions: [], efforts: [] };

export type CreatedTask = { source: NewTaskOptions["source"]; id?: string; cwd: string };

export function NewTaskForm(props: {
  onCreated?: (task: CreatedTask) => Promise<void> | void;
  defaults?: Partial<Pick<NewTaskOptions, "source" | "cwd" | "prompt" | "name">>;
  closeAfterCreate?: "pop" | "window";
}) {
  const preferences = getPreferenceValues<Preferences>();
  const enabledSources = enabledNewTaskSources(preferences);
  const initialSource =
    props.defaults?.source && isNewTaskSourceEnabled(preferences, props.defaults.source)
      ? props.defaults.source
      : (enabledSources[0] ?? "codex-app");
  const { pop } = useNavigation();
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [source, setSource] = useState<NewTaskSource>(initialSource);
  const [cwd, setCwd] = useState(props.defaults?.cwd ?? "");
  const [model, setModel] = useState(DEFAULT_VALUE);
  const [effort, setEffort] = useState(DEFAULT_VALUE);
  const [permission, setPermission] = useState(DEFAULT_VALUE);
  const [capabilities, setCapabilities] = useState(EMPTY_CAPABILITIES);
  const [capabilityError, setCapabilityError] = useState<string>();
  const [isLoadingCapabilities, setIsLoadingCapabilities] = useState(true);
  const discoveryGeneration = useRef(0);

  const refreshCapabilities = useCallback(async () => {
    const generation = ++discoveryGeneration.current;
    setIsLoadingCapabilities(true);
    setCapabilityError(undefined);
    if (!enabledSources.length) {
      setCapabilities(EMPTY_CAPABILITIES);
      setIsLoadingCapabilities(false);
      return;
    }
    try {
      const next =
        source === "opencode-app"
          ? EMPTY_CAPABILITIES
          : source === "opencode-cli"
            ? await discoverOpenCodeCapabilities(preferences)
            : source === "claude"
              ? await discoverClaudeCapabilities(preferences)
              : await discoverCodexCapabilities(source, cwd || undefined, preferences);
      if (generation !== discoveryGeneration.current) return;
      setCapabilities(next);
      setModel((current) =>
        current === DEFAULT_VALUE || next.models.some((option) => option.value === current)
          ? current
          : DEFAULT_VALUE,
      );
      setPermission((current) =>
        current === DEFAULT_VALUE || next.permissions.some((option) => option.value === current)
          ? current
          : DEFAULT_VALUE,
      );
    } catch (cause) {
      if (generation !== discoveryGeneration.current) return;
      setCapabilities(EMPTY_CAPABILITIES);
      setCapabilityError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (generation === discoveryGeneration.current) setIsLoadingCapabilities(false);
    }
  }, [
    cwd,
    preferences.claudeExecutable,
    preferences.codexExecutable,
    preferences.opencodeExecutable,
    source,
    enabledSources.length,
  ]);

  useEffect(() => {
    void refreshCapabilities();
    const interval = setInterval(() => void refreshCapabilities(), 60_000);
    return () => {
      clearInterval(interval);
      discoveryGeneration.current += 1;
    };
  }, [refreshCapabilities]);

  const effortOptions = useMemo(() => {
    const selected = capabilities.models.find((option) => option.value === model);
    return selected?.efforts.length
      ? selected.efforts
      : capabilities.efforts.length
        ? capabilities.efforts
        : [...new Set(capabilities.models.flatMap((option) => option.efforts))];
  }, [capabilities, model]);

  useEffect(() => {
    if (effort !== DEFAULT_VALUE && !effortOptions.includes(effort)) setEffort(DEFAULT_VALUE);
  }, [effort, effortOptions]);

  async function submit(values: {
    cwd: string[];
    prompt: string;
    attachments: string[];
    name: string;
  }) {
    const selectedCwd = values.cwd?.[0] || cwd;
    const prompt = values.prompt?.trim();
    const nextErrors = {
      cwd: selectedCwd ? undefined : "Choose a project directory.",
      prompt: prompt ? undefined : "Write a task first.",
    };
    setErrors(nextErrors);
    if (!selectedCwd || !prompt) return;
    if (
      permission !== DEFAULT_VALUE &&
      /auto|bypass|danger|full[-_ ]?access/i.test(permission) &&
      !(await confirmAlert({
        title: "Use unrestricted permissions?",
        message: `The selected ${permission} mode can let the agent make broad system changes.`,
        primaryAction: { title: "Start Task", style: Alert.ActionStyle.Destructive },
      }))
    ) {
      return;
    }

    const toast = await showToast({ style: Toast.Style.Animated, title: "Starting agent task…" });
    try {
      let id: string | undefined;
      if (source === "codex-app" || source === "codex-cli") {
        const thread = await startCodexTask(
          source,
          {
            cwd: selectedCwd,
            prompt,
            attachments: values.attachments ?? [],
            model: model === DEFAULT_VALUE ? undefined : model,
            effort: effort === DEFAULT_VALUE ? undefined : effort,
            permission: permission === DEFAULT_VALUE ? undefined : permission,
            name: values.name,
          },
          preferences,
        );
        id = thread.id;
      } else if (source === "claude") {
        const created = await runClaudeNewTask(
          {
            cwd: selectedCwd,
            prompt,
            attachments: values.attachments ?? [],
            model: model === DEFAULT_VALUE ? undefined : model,
            effort: effort === DEFAULT_VALUE ? undefined : effort,
            permission: permission === DEFAULT_VALUE ? undefined : permission,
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
      } else if (source === "opencode-cli") {
        const created = await runOpenCodeNewTask(
          {
            cwd: selectedCwd,
            prompt,
            attachments: values.attachments ?? [],
            model: model === DEFAULT_VALUE ? undefined : model,
            effort: effort === DEFAULT_VALUE ? undefined : effort,
            permission: permission === DEFAULT_VALUE ? undefined : permission,
            name: values.name,
          },
          preferences,
        );
        id = created.sessionId;
        void created.run.done.catch(async (cause) => {
          await showToast({
            style: Toast.Style.Failure,
            title: "OpenCode task failed",
            message: cause instanceof Error ? cause.message : String(cause),
          });
        });
      } else {
        const context = (values.attachments ?? []).length
          ? `\n\nLocal context files:\n${values.attachments.map((path) => `- ${path}`).join("\n")}`
          : "";
        await openOpenCodeApp(selectedCwd, `${prompt}${context}`);
      }
      toast.style = Toast.Style.Success;
      toast.title =
        source === "codex-app"
          ? "Codex App task started"
          : source === "codex-cli"
            ? "Codex CLI task started"
            : source === "claude"
              ? "Claude task started"
              : source === "opencode-cli"
                ? "OpenCode CLI task started"
                : "OpenCode App task opened";
      await props.onCreated?.({ source, id, cwd: selectedCwd });
      if (props.closeAfterCreate === "window") await closeMainWindow();
      else pop();
    } catch (cause) {
      toast.style = Toast.Style.Failure;
      toast.title = "Could not start task";
      toast.message = cause instanceof Error ? cause.message : String(cause);
    }
  }

  if (!enabledSources.length) {
    return (
      <Detail
        navigationTitle="New Agent Task"
        markdown="No agents are enabled. Choose the agents installed on this computer in raygent's extension settings."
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
    );
  }

  return (
    <Form
      navigationTitle="New Agent Task"
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Start Task" icon={Icon.Play} onSubmit={submit} />
          <Action
            title="Refresh Harness Options"
            icon={Icon.ArrowClockwise}
            shortcut={Keyboard.Shortcut.Common.Refresh}
            onAction={refreshCapabilities}
          />
        </ActionPanel>
      }
    >
      <Form.Dropdown
        id="source"
        title="Harness"
        value={source}
        onChange={(value) => {
          setSource(value as NewTaskSource);
          setModel(DEFAULT_VALUE);
          setEffort(DEFAULT_VALUE);
          setPermission(DEFAULT_VALUE);
        }}
      >
        {isNewTaskSourceEnabled(preferences, "codex-app") ? (
          <Form.Dropdown.Item value="codex-app" title="Codex App" icon="codex.png" />
        ) : null}
        {isNewTaskSourceEnabled(preferences, "codex-cli") ? (
          <Form.Dropdown.Item value="codex-cli" title="Codex CLI" icon="codex.png" />
        ) : null}
        {isNewTaskSourceEnabled(preferences, "claude") ? (
          <Form.Dropdown.Item value="claude" title="Claude Code" icon="claude.svg" />
        ) : null}
        {isNewTaskSourceEnabled(preferences, "opencode-app") ? (
          <Form.Dropdown.Item value="opencode-app" title="OpenCode App" icon="opencode.png" />
        ) : null}
        {isNewTaskSourceEnabled(preferences, "opencode-cli") ? (
          <Form.Dropdown.Item value="opencode-cli" title="OpenCode CLI" icon="opencode.png" />
        ) : null}
      </Form.Dropdown>
      <Form.FilePicker
        id="cwd"
        title="Project"
        allowMultipleSelection={false}
        canChooseDirectories
        canChooseFiles={false}
        value={cwd ? [cwd] : []}
        error={errors.cwd}
        onChange={(value) => {
          setCwd(value[0] ?? "");
          setErrors((current) => ({ ...current, cwd: undefined }));
        }}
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
      <Form.Separator />
      <Form.Dropdown
        id="model"
        title="Model"
        value={model}
        onChange={(value) => {
          setModel(value);
          setEffort(DEFAULT_VALUE);
        }}
        isLoading={isLoadingCapabilities}
      >
        <Form.Dropdown.Item value={DEFAULT_VALUE} title="Harness Default" />
        {capabilities.models.map((option) => (
          <Form.Dropdown.Item
            key={option.value}
            value={option.value}
            title={option.title}
            icon={Icon.Stars}
          />
        ))}
      </Form.Dropdown>
      <Form.Dropdown id="effort" title="Effort" value={effort} onChange={setEffort}>
        <Form.Dropdown.Item value={DEFAULT_VALUE} title="Model Default" />
        {effortOptions.map((value) => (
          <Form.Dropdown.Item key={value} value={value} title={value} />
        ))}
      </Form.Dropdown>
      <Form.Dropdown
        id="permission"
        title="Permissions"
        value={permission}
        onChange={setPermission}
        isLoading={isLoadingCapabilities}
      >
        <Form.Dropdown.Item
          value={DEFAULT_VALUE}
          title={source === "claude" ? "Raygent Default (Accept Edits)" : "Harness Default"}
        />
        {capabilities.permissions.map((option) => (
          <Form.Dropdown.Item key={option.value} value={option.value} title={option.title} />
        ))}
      </Form.Dropdown>
      <Form.Description
        title="Discovery"
        text={
          capabilityError
            ? `Could not load harness options: ${capabilityError}`
            : source === "opencode-app"
              ? "OpenCode App uses its current in-app model and permission settings."
              : `Loaded live from ${source === "codex-app" ? (isWindows ? "the Windows Codex runtime" : "the bundled Codex App") : source === "codex-cli" ? "the configured Codex CLI" : source === "claude" ? "the installed Claude Code CLI" : "the installed OpenCode CLI"}. Use the Refresh action to reload.`
        }
      />
      <Form.Description
        text={
          source === "opencode-app"
            ? "OpenCode App opens a native prompted session. Model, variant, and permission choices remain controlled by the app."
            : "Codex receives native local-image and file mentions. Claude receives local paths as task context. OpenCode CLI receives files through native attachments."
        }
      />
    </Form>
  );
}
