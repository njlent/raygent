import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import { isWindows, powershellTerminalInvocation } from "./platform";

const execFileAsync = promisify(execFile);

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export async function openTerminalCommand(
  executable: string,
  args: string[],
  cwd: string,
  environment: Record<string, string> = {},
): Promise<void> {
  if (isWindows) {
    const invocation = powershellTerminalInvocation(executable, args);
    const childEnvironment = { ...process.env, ...environment };
    await new Promise<void>((resolve, reject) => {
      const terminal = spawn("wt.exe", ["-d", cwd, invocation.executable, ...invocation.args], {
        cwd,
        env: childEnvironment,
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      terminal.once("spawn", () => {
        terminal.unref();
        resolve();
      });
      terminal.once("error", () => {
        const fallback = spawn(invocation.executable, invocation.args, {
          cwd,
          env: childEnvironment,
          detached: true,
          stdio: "ignore",
          windowsHide: false,
        });
        fallback.once("spawn", () => {
          fallback.unref();
          resolve();
        });
        fallback.once("error", reject);
      });
    });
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
