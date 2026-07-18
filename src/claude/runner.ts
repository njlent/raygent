import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";

import type { Preferences } from "../codex/types";
import type { ClaudeThread } from "./types";
import { openTerminalCommand } from "../agents/terminal";
import { claudeConfigDir, isClaudeSessionLive, setRaygentClaudeRunning } from "./history";

const CLAUDE_CANDIDATES = [
  resolve(homedir(), ".local", "bin", "claude"),
  "/opt/homebrew/bin/claude",
  "/usr/local/bin/claude",
];

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return resolve(homedir(), path.slice(2));
  return path;
}

export async function findClaudeExecutable(preferred?: string): Promise<string> {
  const candidates = [preferred?.trim(), ...CLAUDE_CANDIDATES]
    .filter((candidate): candidate is string => Boolean(candidate))
    .map(expandHome);
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next known location.
    }
  }
  throw new Error(
    "Claude Code executable not found. Install Claude Code or set its path in raygent preferences.",
  );
}

export type ClaudeRun = {
  child: ChildProcessWithoutNullStreams;
  done: Promise<void>;
  stop: () => void;
};

const runs = new Map<string, ClaudeRun>();
const startingRuns = new Map<string, Promise<ClaudeRun>>();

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
  const executable = await findClaudeExecutable(preferences.claudeExecutable);
  const child = spawn(
    executable,
    [
      "--resume",
      thread.id,
      "--print",
      "--output-format",
      "text",
      "--permission-mode",
      "acceptEdits",
    ],
    {
      cwd: thread.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  child.stdout.resume();
  setRaygentClaudeRunning(thread.id, true);

  let stderrTail = "";
  let stopped = false;
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-4_000);
  });

  const done = new Promise<void>((resolveDone, reject) => {
    const fail = (error: Error) => {
      setRaygentClaudeRunning(thread.id, false);
      runs.delete(thread.id);
      reject(error);
    };
    child.once("error", fail);
    child.stdin.once("error", fail);
    child.once("exit", (code, signal) => {
      setRaygentClaudeRunning(thread.id, false);
      runs.delete(thread.id);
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
    stop: () => {
      stopped = true;
      if (child.exitCode === null) child.kill("SIGINT");
    },
  };
  runs.set(thread.id, run);
  child.stdin.end(prompt);
  return run;
}

export async function resumeClaudeInTerminal(
  thread: ClaudeThread,
  preferences: Pick<Preferences, "claudeExecutable">,
): Promise<void> {
  const executable = await findClaudeExecutable(preferences.claudeExecutable);
  const configDir = claudeConfigDir();
  await openTerminalCommand(
    executable,
    ["--resume", thread.id],
    thread.cwd,
    configDir ? { CLAUDE_CONFIG_DIR: configDir } : undefined,
  );
}
