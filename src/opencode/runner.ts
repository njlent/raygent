import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { basename, dirname, join, win32 } from "node:path";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { stat } from "node:fs/promises";

import type { HarnessCapabilities, Preferences } from "../codex/types";
import { findAgentProcessId, focusTerminalForPid, openTerminalCommand } from "../agents/terminal";
import {
  execExecutable,
  findExecutable,
  isWindows,
  spawnExecutable,
  terminateProcess,
} from "../agents/platform";
import type { OpenCodeThread } from "./types";

function windowsNpmNativeOpenCode(npmBinDirectory: string): string {
  return win32.join(npmBinDirectory, "node_modules", "opencode-ai", "bin", "opencode.exe");
}

export function resolveWindowsNpmOpenCode(
  executable: string,
  fileExists: (path: string) => boolean = existsSync,
): string {
  if (!["opencode.cmd", "opencode.ps1"].includes(basename(executable).toLowerCase())) {
    return executable;
  }
  const nativeExecutable = windowsNpmNativeOpenCode(dirname(executable));
  return fileExists(nativeExecutable) ? nativeExecutable : executable;
}

const WINDOWS_NPM_NATIVE_OPEN_CODE =
  isWindows && process.env.APPDATA
    ? windowsNpmNativeOpenCode(join(process.env.APPDATA, "npm"))
    : undefined;

const OPEN_CODE_CANDIDATES = [
  join(homedir(), ".opencode", "bin", isWindows ? "opencode.exe" : "opencode"),
  join(homedir(), ".local", "bin", isWindows ? "opencode.exe" : "opencode"),
  ...(isWindows
    ? [
        WINDOWS_NPM_NATIVE_OPEN_CODE,
        process.env.APPDATA ? join(process.env.APPDATA, "npm", "opencode.cmd") : undefined,
        join(homedir(), "scoop", "shims", "opencode.exe"),
        process.env.ChocolateyInstall
          ? join(process.env.ChocolateyInstall, "bin", "opencode.exe")
          : undefined,
      ]
    : ["/opt/homebrew/bin/opencode", "/usr/local/bin/opencode"]),
].filter((path): path is string => Boolean(path));

const OPEN_CODE_APP_CANDIDATES = isWindows
  ? [
      process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, "Programs", "OpenCode", "OpenCode.exe")
        : undefined,
      process.env.LOCALAPPDATA
        ? join(process.env.LOCALAPPDATA, "OpenCode", "OpenCode.exe")
        : undefined,
      process.env.ProgramFiles
        ? join(process.env.ProgramFiles, "OpenCode", "OpenCode.exe")
        : undefined,
    ].filter((path): path is string => Boolean(path))
  : ["/Applications/OpenCode.app"];

export async function findOpenCodeExecutable(preferred?: string): Promise<string> {
  const executable = await findExecutable({
    preferred,
    candidates: OPEN_CODE_CANDIDATES,
    commands: ["opencode"],
  });
  if (executable) return isWindows ? resolveWindowsNpmOpenCode(executable) : executable;
  throw new Error(
    "OpenCode executable not found. Install OpenCode or set its path in raygent preferences.",
  );
}

export async function findOpenCodeApp(): Promise<string | undefined> {
  for (const path of OPEN_CODE_APP_CANDIDATES) {
    try {
      await stat(path);
      return path;
    } catch {
      // Keep checking platform-standard install locations.
    }
  }
  return undefined;
}

export type OpenCodeRun = {
  child: ChildProcessWithoutNullStreams;
  started: Promise<string>;
  done: Promise<void>;
  stop: () => void;
  readonly sessionId: string | undefined;
  readonly output: string;
  subscribe: (listener: (text: string) => void) => () => void;
};

const runs = new Map<string, OpenCodeRun>();
const startingSessions = new Set<string>();

export function isOpenCodeRunning(sessionId: string): boolean {
  return runs.has(sessionId) || startingSessions.has(sessionId);
}

export function getOpenCodeRun(sessionId: string): OpenCodeRun | undefined {
  return runs.get(sessionId);
}

export function parseOpenCodeStreamLine(line: string): {
  sessionId?: string;
  text?: string;
  activity?: string;
} {
  const event = JSON.parse(line) as Record<string, unknown>;
  const part = event.part && typeof event.part === "object" ? event.part : undefined;
  const values = part as Record<string, unknown> | undefined;
  return {
    sessionId: typeof event.sessionID === "string" ? event.sessionID : undefined,
    text: event.type === "text" && typeof values?.text === "string" ? values.text : undefined,
    activity:
      event.type === "tool_use" && typeof values?.tool === "string" ? values.tool : undefined,
  };
}

function braceDelta(line: string): number {
  let delta = 0;
  let quoted = false;
  let escaped = false;
  for (const character of line) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && quoted) {
      escaped = true;
      continue;
    }
    if (character === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (character === "{") delta += 1;
    if (character === "}") delta -= 1;
  }
  return delta;
}

export function parseOpenCodeModelsVerbose(output: string): HarnessCapabilities {
  const models: HarnessCapabilities["models"] = [];
  const efforts = new Set<string>();
  let identifier = "";
  let block: string[] = [];
  let depth = 0;

  const finish = () => {
    if (!identifier || !block.length) return;
    try {
      const metadata = JSON.parse(block.join("\n")) as {
        name?: string;
        variants?: Record<string, unknown>;
      };
      const modelEfforts = Object.keys(metadata.variants ?? {});
      modelEfforts.forEach((value) => efforts.add(value));
      models.push({
        value: identifier,
        title: metadata.name ? `${metadata.name} (${identifier.split("/")[0]})` : identifier,
        efforts: modelEfforts,
      });
    } catch {
      models.push({ value: identifier, title: identifier, efforts: [] });
    }
    identifier = "";
    block = [];
    depth = 0;
  };

  for (const line of output.split("\n")) {
    if (!block.length) {
      if (line.startsWith("{") && identifier) {
        block.push(line);
        depth = braceDelta(line);
        if (depth === 0) finish();
      } else if (/^[^\s{][^\s]*\/[^\s]+$/.test(line.trim())) {
        identifier = line.trim();
      }
      continue;
    }
    block.push(line);
    depth += braceDelta(line);
    if (depth === 0) finish();
  }
  finish();
  return {
    models,
    efforts: [...efforts],
    permissions: [{ value: "auto", title: "Auto-Approve Allowed Actions (Dangerous)" }],
  };
}

export async function discoverOpenCodeCapabilities(
  preferences: Pick<Preferences, "opencodeExecutable">,
): Promise<HarnessCapabilities> {
  const executable = await findOpenCodeExecutable(preferences.opencodeExecutable);
  const { stdout } = await execExecutable(executable, ["models", "--verbose"], {
    timeout: 15_000,
    maxBuffer: 8 * 1_024 * 1_024,
  });
  return parseOpenCodeModelsVerbose(stdout);
}

export async function runOpenCodeTurn(
  thread: OpenCodeThread,
  prompt: string,
  attachments: string[],
  preferences: Pick<Preferences, "opencodeExecutable">,
): Promise<OpenCodeRun> {
  if (isOpenCodeRunning(thread.id)) throw new Error("OpenCode is already working on this session.");
  startingSessions.add(thread.id);
  try {
    return await launchOpenCodeRun({
      expectedSessionId: thread.id,
      cwd: thread.cwd,
      prompt,
      attachments,
      preferences,
    });
  } finally {
    startingSessions.delete(thread.id);
  }
}

export async function runOpenCodeNewTask(
  params: {
    cwd: string;
    prompt: string;
    attachments: string[];
    model?: string;
    effort?: string;
    permission?: string;
    name?: string;
  },
  preferences: Pick<Preferences, "opencodeExecutable">,
): Promise<{ sessionId: string; run: OpenCodeRun }> {
  const run = await launchOpenCodeRun({ ...params, preferences });
  return { sessionId: await run.started, run };
}

async function launchOpenCodeRun(params: {
  expectedSessionId?: string;
  cwd: string;
  prompt: string;
  attachments: string[];
  preferences: Pick<Preferences, "opencodeExecutable">;
  model?: string;
  effort?: string;
  permission?: string;
  name?: string;
}): Promise<OpenCodeRun> {
  const executable = await findOpenCodeExecutable(params.preferences.opencodeExecutable);
  const child = spawnExecutable(
    executable,
    [
      "run",
      ...(params.expectedSessionId ? ["--session", params.expectedSessionId] : []),
      "--format",
      "json",
      "--dir",
      params.cwd,
      ...(params.attachments ?? []).flatMap((path) => ["--file", path]),
      ...(params.model?.trim() ? ["--model", params.model.trim()] : []),
      ...(params.effort?.trim() ? ["--variant", params.effort.trim()] : []),
      ...(params.permission === "auto" ? ["--auto"] : []),
      ...(params.name?.trim() ? ["--title", params.name.trim()] : []),
      params.prompt,
    ],
    { cwd: params.cwd, env: { ...process.env, OPENCODE_CLIENT: "raygent" } },
  );

  const listeners = new Set<(text: string) => void>();
  let sessionId = params.expectedSessionId;
  let output = "";
  let stdoutBuffer = "";
  let stderrTail = "";
  let stopped = false;
  let resolveStarted: (id: string) => void = () => undefined;
  let rejectStarted: (error: Error) => void = () => undefined;
  let startedSettled = Boolean(sessionId);
  const started = new Promise<string>((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
    if (sessionId) resolve(sessionId);
  });
  const publish = (next: string) => {
    if (!next) return;
    output = output ? `${output}\n\n${next}` : next;
    for (const listener of listeners) listener(output);
  };

  const claimSession = (id: string) => {
    if (sessionId && sessionId !== id) return;
    sessionId = id;
    runs.set(id, run);
    if (!startedSettled) {
      startedSettled = true;
      resolveStarted(id);
    }
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = stdoutBuffer.slice(0, newline).trim();
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line) {
        try {
          const event = parseOpenCodeStreamLine(line);
          if (event.sessionId) claimSession(event.sessionId);
          if (event.text) publish(event.text);
        } catch {
          // Ignore a concurrently written partial JSON event.
        }
      }
      newline = stdoutBuffer.indexOf("\n");
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-4_000);
  });

  const done = new Promise<void>((resolveDone, reject) => {
    const fail = (error: Error) => {
      if (sessionId) runs.delete(sessionId);
      if (!startedSettled) {
        startedSettled = true;
        rejectStarted(error);
      }
      reject(error);
    };
    child.once("error", fail);
    child.once("exit", (code, signal) => {
      if (sessionId) runs.delete(sessionId);
      if (!startedSettled) {
        startedSettled = true;
        rejectStarted(
          new Error(
            stderrTail.trim() ||
              `OpenCode exited before creating a session (${signal ?? code ?? "unknown"})`,
          ),
        );
      }
      if (code === 0 || stopped) resolveDone();
      else
        reject(new Error(stderrTail.trim() || `OpenCode exited (${signal ?? code ?? "unknown"})`));
    });
  });

  const run: OpenCodeRun = {
    child,
    started,
    done,
    get sessionId() {
      return sessionId;
    },
    get output() {
      return output;
    },
    subscribe: (listener: (text: string) => void) => {
      listeners.add(listener);
      if (output) listener(output);
      return () => listeners.delete(listener);
    },
    stop: () => {
      stopped = true;
      terminateProcess(child, "SIGINT");
    },
  };
  if (sessionId) runs.set(sessionId, run);
  child.stdin.end();
  return run;
}

export async function resumeOpenCodeInTerminal(
  thread: OpenCodeThread,
  preferences: Pick<Preferences, "opencodeExecutable">,
): Promise<void> {
  const livePid = await findAgentProcessId(["opencode", thread.id]);
  if (livePid && (await focusTerminalForPid(livePid, { cwd: thread.cwd, title: thread.title })))
    return;
  const executable = await findOpenCodeExecutable(preferences.opencodeExecutable);
  await openTerminalCommand(executable, ["--session", thread.id], thread.cwd);
}

export function openCodeAppUrl(cwd: string, prompt?: string): string {
  const target = new URL(prompt ? "opencode://new-session" : "opencode://open-project");
  target.searchParams.set("directory", cwd);
  if (prompt) target.searchParams.set("prompt", prompt);
  return target.toString();
}

export async function openOpenCodeApp(cwd: string, prompt?: string): Promise<void> {
  const { open } = await import("@raycast/api");
  await open(openCodeAppUrl(cwd, prompt));
}

export async function openCodeDatabasePath(
  preferences: Pick<Preferences, "opencodeExecutable">,
): Promise<string> {
  const executable = await findOpenCodeExecutable(preferences.opencodeExecutable);
  const { stdout } = await execExecutable(executable, ["db", "path"], { timeout: 10_000 });
  return stdout.trim();
}
