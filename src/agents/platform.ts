import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve, win32 } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const isWindows = process.platform === "win32";
export const isMacOS = process.platform === "darwin";

export function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (/^~[\\/]/.test(value)) return resolve(homedir(), value.slice(2));
  return value;
}

export function projectName(path: string): string {
  if (/^[a-z]:[\\/]/i.test(path) || path.includes("\\")) return win32.basename(path) || path;
  return basename(path) || path;
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, isWindows ? constants.F_OK : constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function isPath(value: string): boolean {
  return isAbsolute(value) || value.includes("/") || value.includes("\\");
}

function pathCandidates(command: string): string[] {
  if (isPath(command)) return [expandHome(command)];
  const directories = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  if (!isWindows) return directories.map((directory) => join(directory, command));

  const extensions = extname(command)
    ? [""]
    : (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
        .split(";")
        .filter(Boolean)
        .map((extension) => extension.toLowerCase());
  return directories.flatMap((directory) => [
    ...extensions.map((extension) => join(directory, `${command}${extension}`)),
    join(directory, command),
  ]);
}

export async function findExecutable(options: {
  preferred?: string;
  candidates?: string[];
  commands?: string[];
}): Promise<string | undefined> {
  const requested = options.preferred?.trim();
  const values = [
    ...(requested ? (isPath(requested) ? [expandHome(requested)] : pathCandidates(requested)) : []),
    ...(options.candidates ?? []).map(expandHome),
    ...(options.commands ?? []).flatMap(pathCandidates),
  ];
  const seen = new Set<string>();
  for (const value of values) {
    const key = isWindows ? value.toLowerCase() : value;
    if (seen.has(key)) continue;
    seen.add(key);
    if (await isExecutableFile(value)) return value;
  }
  return undefined;
}

function powershellLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function executableInvocation(executable: string, args: string[]) {
  if (!isWindows || ![".cmd", ".bat", ".ps1"].includes(extname(executable).toLowerCase())) {
    return { executable, args };
  }
  const script = `& ${[executable, ...args].map(powershellLiteral).join(" ")}; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`;
  return {
    executable: `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
  };
}

function childEnvironment(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv | undefined {
  if (!isWindows) return env;

  const source = env ?? process.env;
  const result = Object.fromEntries(
    Object.entries(source).filter(([key]) => key.toLowerCase() !== "path"),
  );
  const systemRoot = source.SystemRoot ?? process.env.SystemRoot ?? "C:\\Windows";
  const programFiles = source.ProgramFiles ?? process.env.ProgramFiles ?? "C:\\Program Files";
  const appData = source.APPDATA ?? process.env.APPDATA;
  const paths = [
    dirname(process.execPath),
    join(programFiles, "nodejs"),
    ...(appData ? [join(appData, "npm")] : []),
    join(systemRoot, "System32"),
    source.PATH ?? source.Path ?? process.env.PATH ?? "",
  ]
    .flatMap((value) => value.split(delimiter))
    .filter(Boolean);
  result.Path = [...new Map(paths.map((path) => [path.toLowerCase(), path])).values()].join(
    delimiter,
  );
  return result;
}

export function spawnExecutable(
  executable: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): ChildProcessWithoutNullStreams {
  const invocation = executableInvocation(executable, args);
  return spawn(invocation.executable, invocation.args, {
    ...options,
    env: childEnvironment(options.env),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

export async function execExecutable(
  executable: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number } = {},
): Promise<{ stdout: string; stderr: string }> {
  const invocation = executableInvocation(executable, args);
  const result = await execFileAsync(invocation.executable, invocation.args, {
    ...options,
    env: childEnvironment(options.env),
    encoding: "utf8",
    windowsHide: true,
  });
  return { stdout: result.stdout, stderr: result.stderr };
}

export function powershellTerminalInvocation(executable: string, args: string[]) {
  const command = `& ${[executable, ...args].map(powershellLiteral).join(" ")}`;
  return {
    executable: `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
    args: [
      "-NoLogo",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-NoExit",
      "-EncodedCommand",
      Buffer.from(command, "utf16le").toString("base64"),
    ],
  };
}

export function terminateProcess(
  child: ChildProcessWithoutNullStreams,
  signal: NodeJS.Signals = "SIGTERM",
): void {
  if (child.exitCode !== null) return;
  if (!isWindows || !child.pid) {
    child.kill(signal);
    return;
  }
  const killer = spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], {
    stdio: "ignore",
    windowsHide: true,
  });
  killer.once("error", () => child.kill());
  killer.once("exit", (code) => {
    if (code !== 0 && child.exitCode === null) child.kill();
  });
}
