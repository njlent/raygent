import { execFile } from "node:child_process";
import { promisify } from "node:util";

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
