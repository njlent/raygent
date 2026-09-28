import type {
  AppServerMessage,
  CodexThread,
  HarnessCapabilities,
  DesktopRequest,
  JsonRpcId,
  LiveThread,
  Preferences,
  NewTaskSource,
  UserInput,
} from "./types";
import {
  AppServerClient,
  findCodexAppExecutable,
  findCodexExecutable,
  getAppServer,
} from "./app-server-client";
import { DesktopIpcClient, getDesktopIpc, LOCAL_CODEX_HOST_ID } from "./desktop-ipc-client";
import { findAgentProcessId, focusTerminalForPid, openTerminalCommand } from "../agents/terminal";
import { extname } from "node:path";
import { projectName } from "../agents/platform";

export type ControllerClients = {
  appServer: AppServerClient;
  desktop: DesktopIpcClient | null;
};

export async function connectController(
  preferences: Pick<Preferences, "codexExecutable">,
  options: { connectDesktop?: boolean } = {},
): Promise<ControllerClients> {
  const [appServer, desktop] = await Promise.all([
    getAppServer(preferences),
    options.connectDesktop === false ? Promise.resolve(null) : getDesktopIpc(),
  ]);
  return { appServer, desktop };
}

export async function sendThreadMessage(
  clients: ControllerClients,
  threadId: string,
  text: string,
  attachments: string[] = [],
  hostId = LOCAL_CODEX_HOST_ID,
): Promise<"desktop" | "appServer"> {
  const input = userInput(text, attachments);
  if (clients.desktop?.getLiveThread(threadId, hostId)) {
    await clients.desktop.sendMessage(threadId, input, hostId);
    return "desktop";
  }
  if (hostId !== LOCAL_CODEX_HOST_ID) {
    throw new Error("Connect this remote host in ChatGPT before sending a message.");
  }
  await clients.appServer.sendInput(threadId, input);
  return "appServer";
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "heic", "avif"]);

export function userInput(text: string, attachments: string[]): UserInput[] {
  return [
    { type: "text", text, text_elements: [] },
    ...attachments.map((path): UserInput => {
      const extension = extname(path).slice(1).toLowerCase();
      if (IMAGE_EXTENSIONS.has(extension)) return { type: "localImage", path };
      return { type: "mention", name: projectName(path), path };
    }),
  ];
}

export async function startCodexTask(
  source: Extract<NewTaskSource, "codex-app" | "codex-cli">,
  params: {
    cwd: string;
    prompt: string;
    attachments: string[];
    model?: string;
    effort?: string;
    permission?: string;
    name?: string;
  },
  preferences: Pick<Preferences, "codexExecutable">,
): Promise<CodexThread> {
  const appServer = await getHarnessAppServer(source, preferences);
  return appServer.startThread({
    cwd: params.cwd,
    input: userInput(params.prompt, params.attachments),
    model: params.model,
    effort: params.effort,
    permissions: params.permission,
    name: params.name,
    source: source === "codex-cli" ? "cli" : "appServer",
  });
}

const harnessClients = new Map<string, Promise<AppServerClient>>();

async function harnessExecutable(
  source: Extract<NewTaskSource, "codex-app" | "codex-cli">,
  preferences: Pick<Preferences, "codexExecutable">,
): Promise<string> {
  if (source === "codex-app") return findCodexAppExecutable(preferences.codexExecutable);
  return findCodexExecutable(preferences.codexExecutable, false);
}

async function getHarnessAppServer(
  source: Extract<NewTaskSource, "codex-app" | "codex-cli">,
  preferences: Pick<Preferences, "codexExecutable">,
): Promise<AppServerClient> {
  const executable = await harnessExecutable(source, preferences);
  const key = `${source}:${executable}`;
  let client = harnessClients.get(key);
  if (!client) {
    client = AppServerClient.connectExecutable(executable);
    harnessClients.set(key, client);
    void client.then(
      (connected) => connected.once("exit", () => harnessClients.delete(key)),
      () => harnessClients.delete(key),
    );
  }
  return client;
}

export async function discoverCodexCapabilities(
  source: Extract<NewTaskSource, "codex-app" | "codex-cli">,
  cwd: string | undefined,
  preferences: Pick<Preferences, "codexExecutable">,
): Promise<HarnessCapabilities> {
  const executable = await harnessExecutable(source, preferences);
  const client = await AppServerClient.connectExecutable(executable);
  try {
    const [models, permissions] = await Promise.all([
      client.listModels(),
      client.listPermissionProfiles(cwd),
    ]);
    return {
      models: models.map((model) => ({
        value: model.model,
        title: `${model.displayName}${model.isDefault ? " (Default)" : ""}`,
        description: model.description,
        efforts: model.supportedReasoningEfforts.map((option) => option.reasoningEffort),
        defaultEffort: model.defaultReasoningEffort,
      })),
      permissions: permissions
        .filter((profile) => profile.allowed)
        .map((profile) => ({
          value: profile.id,
          title: profile.id,
          description: profile.description ?? undefined,
        })),
      efforts: [],
    };
  } finally {
    client.dispose();
  }
}

export async function interruptThread(
  clients: ControllerClients,
  thread: CodexThread,
  live: LiveThread | undefined,
  turnId: string | null,
): Promise<void> {
  if (live && clients.desktop) {
    await clients.desktop.interrupt(thread.id, live.hostId);
    return;
  }
  if (!turnId) throw new Error("No active turn found");
  await clients.appServer.interrupt(thread.id, turnId);
}

export function isApprovalRequest(request: DesktopRequest): request is DesktopRequest & {
  method: "item/commandExecution/requestApproval" | "item/fileChange/requestApproval";
} {
  return (
    request.method === "item/commandExecution/requestApproval" ||
    request.method === "item/fileChange/requestApproval"
  );
}

export function appServerRequestThreadId(message: AppServerMessage): string | null {
  if (!message.params || typeof message.params !== "object") return null;
  const threadId = (message.params as Record<string, unknown>).threadId;
  return typeof threadId === "string" ? threadId : null;
}

export function respondToAppServerApproval(
  appServer: AppServerClient,
  requestId: JsonRpcId,
  decision: "accept" | "acceptForSession" | "decline" | "cancel",
): void {
  appServer.respond(requestId, { decision });
}

export async function resumeCodexInTerminal(
  thread: CodexThread,
  preferences: Pick<Preferences, "codexExecutable">,
): Promise<void> {
  const livePid = await findAgentProcessId(["codex", thread.id]);
  if (
    livePid &&
    (await focusTerminalForPid(livePid, {
      cwd: thread.cwd,
      title: thread.name ?? thread.preview.split("\n")[0],
    }))
  )
    return;
  const executable = await findCodexExecutable(preferences.codexExecutable);
  await openTerminalCommand(executable, ["resume", thread.id], thread.cwd);
}
