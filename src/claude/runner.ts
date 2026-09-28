import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

import type { HarnessCapabilities, Preferences } from "../codex/types";
import type { ClaudeThread } from "./types";
import { parseClaudeRateLimitEvent, type ClaudeRateLimitInfo } from "./quota-types";
import { focusTerminalForPid, openTerminalCommand } from "../agents/terminal";
import {
  execExecutable,
  findExecutable,
  isWindows,
  spawnExecutable,
  terminateProcess,
} from "../agents/platform";
import {
  claudeConfigDir,
  isClaudeSessionLive,
  liveClaudeSessionPid,
  setRaygentClaudeRunning,
} from "./history";

const CLAUDE_CANDIDATES = [
  join(homedir(), ".local", "bin", isWindows ? "claude.exe" : "claude"),
  ...(isWindows
    ? [process.env.APPDATA ? join(process.env.APPDATA, "npm", "claude.cmd") : undefined]
    : ["/opt/homebrew/bin/claude", "/usr/local/bin/claude"]),
].filter((path): path is string => Boolean(path));

export async function findClaudeExecutable(preferred?: string): Promise<string> {
  const executable = await findExecutable({
    preferred,
    candidates: CLAUDE_CANDIDATES,
    commands: ["claude"],
  });
  if (executable) return executable;
  throw new Error(
    "Claude Code executable not found. Install Claude Code or set its path in raygent preferences.",
  );
}

export type ClaudeRun = {
  child: ChildProcessWithoutNullStreams;
  done: Promise<void>;
  stop: () => void;
  readonly output: string;
  subscribe: (listener: (text: string) => void) => () => void;
};

const runs = new Map<string, ClaudeRun>();
const startingRuns = new Map<string, Promise<ClaudeRun>>();

export function parseClaudeStreamLine(
  line: string,
  partial: string,
): { partial: string; text?: string; rateLimit?: ClaudeRateLimitInfo } {
  const event = JSON.parse(line) as Record<string, unknown>;
  const rateLimit = parseClaudeRateLimitEvent(event);
  if (rateLimit) return { partial, rateLimit };
  if (event.type === "stream_event" && event.event && typeof event.event === "object") {
    const streamEvent = event.event as Record<string, unknown>;
    const delta = streamEvent.delta as Record<string, unknown> | undefined;
    if (streamEvent.type === "content_block_delta" && typeof delta?.text === "string") {
      const next = partial + delta.text;
      return { partial: next, text: next };
    }
  }
  if (event.type === "assistant" && event.message && typeof event.message === "object") {
    const content = (event.message as Record<string, unknown>).content;
    if (Array.isArray(content)) {
      const text = content
        .flatMap((block) =>
          block &&
          typeof block === "object" &&
          (block as Record<string, unknown>).type === "text" &&
          typeof (block as Record<string, unknown>).text === "string"
            ? [(block as Record<string, unknown>).text as string]
            : [],
        )
        .join("\n\n");
      if (text) return { partial, text };
    }
  }
  if (event.type === "result" && typeof event.result === "string") {
    return { partial, text: event.result };
  }
  return { partial };
}

export function getClaudeRun(sessionId: string): ClaudeRun | undefined {
  return runs.get(sessionId);
}

export async function runClaudeTurn(
  thread: ClaudeThread,
  prompt: string,
  preferences: Pick<Preferences, "claudeExecutable">,
): Promise<ClaudeRun> {
  const existing = runs.get(thread.id);
  if (existing) throw new Error("Claude Code is already working on this session.");
  const starting = startingRuns.get(thread.id);
  if (starting) throw new Error("Claude Code is already starting this session.");

  const start = startClaudeRun(thread, prompt, preferences);
  startingRuns.set(thread.id, start);
  try {
    return await start;
  } finally {
    startingRuns.delete(thread.id);
  }
}

async function startClaudeRun(
  thread: ClaudeThread,
  prompt: string,
  preferences: Pick<Preferences, "claudeExecutable">,
): Promise<ClaudeRun> {
  if (await isClaudeSessionLive(thread.id)) {
    throw new Error("This Claude Code session is active elsewhere. Resume it in Terminal.");
  }
  return launchClaudeRun({
    sessionId: thread.id,
    cwd: thread.resumeCwd ?? thread.cwd,
    prompt,
    preferences,
    resume: true,
  });
}

export async function runClaudeNewTask(
  params: {
    cwd: string;
    prompt: string;
    attachments: string[];
    model?: string;
    effort?: string;
    permission?: string;
    name?: string;
  },
  preferences: Pick<Preferences, "claudeExecutable">,
): Promise<{ sessionId: string; run: ClaudeRun }> {
  const sessionId = randomUUID();
  const context = params.attachments.length
    ? `\n\nLocal context files:\n${params.attachments.map((path) => `- ${path}`).join("\n")}`
    : "";
  const run = await launchClaudeRun({
    sessionId,
    cwd: params.cwd,
    prompt: `${params.prompt}${context}`,
    preferences,
    model: params.model,
    effort: params.effort,
    permissionMode: params.permission,
    name: params.name,
    resume: false,
  });
  return { sessionId, run };
}

async function launchClaudeRun(params: {
  sessionId: string;
  cwd: string;
  prompt: string;
  preferences: Pick<Preferences, "claudeExecutable">;
  resume: boolean;
  model?: string;
  effort?: string;
  permissionMode?: string;
  name?: string;
}): Promise<ClaudeRun> {
  const executable = await findClaudeExecutable(params.preferences.claudeExecutable);
  const sessionArgs = params.resume
    ? ["--resume", params.sessionId]
    : ["--session-id", params.sessionId];
  const child = spawnExecutable(
    executable,
    [
      ...sessionArgs,
      "--print",
      "--verbose",
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--permission-mode",
      params.permissionMode?.trim() || "acceptEdits",
      ...(params.model?.trim() ? ["--model", params.model.trim()] : []),
      ...(params.effort?.trim() ? ["--effort", params.effort.trim()] : []),
      ...(params.name?.trim() ? ["--name", params.name.trim()] : []),
    ],
    { cwd: params.cwd, env: process.env },
  );
  setRaygentClaudeRunning(params.sessionId, true);

  const listeners = new Set<(text: string) => void>();
  let output = "";
  let partial = "";
  let stdoutBuffer = "";
  const publish = (text: string) => {
    if (!text || text === output) return;
    output = text;
    for (const listener of listeners) listener(output);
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
          const next = parseClaudeStreamLine(line, partial);
          partial = next.partial;
          if (next.text) publish(next.text);
          if (next.rateLimit) {
            void import("./quota").then(({ storeClaudeRateLimit }) =>
              storeClaudeRateLimit(next.rateLimit!).catch(() => undefined),
            );
          }
        } catch {
          // Ignore a concurrently written partial JSON line.
        }
      }
      newline = stdoutBuffer.indexOf("\n");
    }
  });

  let stderrTail = "";
  let stopped = false;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-4_000);
  });

  const done = new Promise<void>((resolveDone, reject) => {
    const fail = (error: Error) => {
      setRaygentClaudeRunning(params.sessionId, false);
      runs.delete(params.sessionId);
      reject(error);
    };
    child.once("error", fail);
    child.stdin.once("error", fail);
    child.once("exit", (code, signal) => {
      setRaygentClaudeRunning(params.sessionId, false);
      runs.delete(params.sessionId);
      if (code === 0 || stopped) resolveDone();
      else
        reject(
          new Error(stderrTail.trim() || `Claude Code exited (${signal ?? code ?? "unknown"})`),
        );
    });
  });

  const run = {
    child,
    done,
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
  runs.set(params.sessionId, run);
  child.stdin.end(params.prompt);
  return run;
}

function optionBlock(help: string, flag: string): string {
  const start = help.indexOf(`  ${flag}`);
  if (start < 0) return "";
  const rest = help.slice(start);
  const next = rest.slice(1).search(/\n {2}-(?:-|\w)/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function titleCaseOption(value: string): string {
  return value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("-", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function parseClaudeCapabilities(help: string): HarnessCapabilities {
  const modelBlock = optionBlock(help, "--model");
  const effortBlock = optionBlock(help, "--effort");
  const permissionBlock = optionBlock(help, "--permission-mode");
  const efforts = [
    ...new Set(
      (effortBlock.match(/\(([^)]+)\)/)?.[1] ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => /^[a-z][a-z0-9-]*$/i.test(value)),
    ),
  ];
  const modelValues = [...modelBlock.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  const permissionValues = [...permissionBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  return {
    models: [...new Set(modelValues)].map((value) => ({
      value,
      title: titleCaseOption(value),
      efforts,
    })),
    efforts,
    permissions: [...new Set(permissionValues)].map((value) => ({
      value,
      title:
        value === "bypassPermissions" ? "Bypass Permissions (Dangerous)" : titleCaseOption(value),
    })),
  };
}

export async function discoverClaudeCapabilities(
  preferences: Pick<Preferences, "claudeExecutable">,
): Promise<HarnessCapabilities> {
  const executable = await findClaudeExecutable(preferences.claudeExecutable);
  const { stdout, stderr } = await execExecutable(executable, ["--help"], {
    timeout: 10_000,
    maxBuffer: 1_024 * 1_024,
  });
  return parseClaudeCapabilities(stdout || stderr);
}

export async function resumeClaudeInTerminal(
  thread: ClaudeThread,
  preferences: Pick<Preferences, "claudeExecutable">,
): Promise<void> {
  const livePid = await liveClaudeSessionPid(thread.id);
  if (livePid && (await focusTerminalForPid(livePid, { cwd: thread.cwd, title: thread.title })))
    return;
  const executable = await findClaudeExecutable(preferences.claudeExecutable);
  const configDir = claudeConfigDir();
  await openTerminalCommand(
    executable,
    ["--resume", thread.id],
    thread.resumeCwd ?? thread.cwd,
    configDir ? { CLAUDE_CONFIG_DIR: configDir } : undefined,
  );
}
