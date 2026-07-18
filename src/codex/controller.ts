import type {
  AppServerMessage,
  CodexThread,
  DesktopRequest,
  JsonRpcId,
  LiveThread,
  Preferences,
} from "./types";
import { AppServerClient, getAppServer } from "./app-server-client";
import { DesktopIpcClient, getDesktopIpc } from "./desktop-ipc-client";
import { findCodexExecutable } from "./app-server-client";
import { openTerminalCommand } from "../agents/terminal";

export type ControllerClients = {
  appServer: AppServerClient;
  desktop: DesktopIpcClient | null;
};

export async function connectController(
  preferences: Pick<Preferences, "codexExecutable">,
): Promise<ControllerClients> {
  const [appServer, desktop] = await Promise.all([getAppServer(preferences), getDesktopIpc()]);
  return { appServer, desktop };
}

export async function sendThreadMessage(
  clients: ControllerClients,
  threadId: string,
  text: string,
): Promise<"desktop" | "appServer"> {
  if (clients.desktop?.getLiveThread(threadId)) {
    await clients.desktop.sendMessage(threadId, text);
    return "desktop";
  }
  await clients.appServer.sendMessage(threadId, text);
  return "appServer";
}

export async function interruptThread(
  clients: ControllerClients,
  thread: CodexThread,
  live: LiveThread | undefined,
  turnId: string | null,
): Promise<void> {
  if (live && clients.desktop) {
    await clients.desktop.interrupt(thread.id);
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
  const executable = await findCodexExecutable(preferences.codexExecutable);
  await openTerminalCommand(executable, ["resume", thread.id], thread.cwd);
}
