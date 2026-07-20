import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import { isWindows, powershellTerminalInvocation } from "./platform";

const execFileAsync = promisify(execFile);

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

async function launchWindowsPowerShell(
  executable: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const invocation = powershellTerminalInvocation(executable, args);
  const command = `start "" "${invocation.executable}" ${invocation.args.join(" ")}`;
  const commandPrompt = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\cmd.exe`;
  await new Promise<void>((resolve, reject) => {
    const launcher = spawn(commandPrompt, ["/d", "/s", "/c", command], {
      cwd,
      env,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: true,
    });
    launcher.once("error", reject);
    launcher.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`PowerShell launcher exited (${signal ?? code ?? "unknown"})`));
    });
  });
}

export async function openTerminalCommand(
  executable: string,
  args: string[],
  cwd: string,
  environment: Record<string, string> = {},
): Promise<void> {
  if (isWindows) {
    const childEnvironment = { ...process.env, ...environment };
    await launchWindowsPowerShell(executable, args, cwd, childEnvironment);
    return;
  }
  const environmentArgs = Object.entries(environment).map(([name, value]) => `${name}=${value}`);
  const invocation = [
    ...(environmentArgs.length ? ["/usr/bin/env", ...environmentArgs] : []),
    executable,
    ...args,
  ];
  const command = `cd ${shellQuote(cwd)} && ${invocation.map(shellQuote).join(" ")}`;
  const script = [
    `const terminal = Application("Terminal");`,
    `terminal.doScript(${JSON.stringify(command)});`,
    `terminal.activate();`,
  ].join("\n");
  await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", script]);
}
