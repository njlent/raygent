import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import { isWindows, powershellTerminalInvocation } from "./platform";

const execFileAsync = promisify(execFile);
const PROCESS_LIST_BUFFER = 4 * 1_024 * 1_024;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

function windowsPowershell(): string {
  return `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

async function execPowershellScript(
  script: string,
  timeout: number,
): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync(
    windowsPowershell(),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    { timeout, windowsHide: true, maxBuffer: PROCESS_LIST_BUFFER, encoding: "utf8" },
  );
}

export function parseProcessList(output: string): Array<{ pid: number; command: string }> {
  return output.split("\n").flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    return match ? [{ pid: Number(match[1]), command: match[2] }] : [];
  });
}

export function matchesCommandLine(command: string, markers: string[]): boolean {
  const haystack = command.toLowerCase();
  return markers.length > 0 && markers.every((marker) => haystack.includes(marker.toLowerCase()));
}

export function ttyDevicePath(tty: string): string | undefined {
  const name = tty.trim();
  if (!name || name === "??" || name === "-") return undefined;
  return name.startsWith("/dev/") ? name : `/dev/${name}`;
}

export async function findAgentProcessId(markers: string[]): Promise<number | undefined> {
  try {
    const { stdout } = isWindows
      ? await execPowershellScript(
          `Get-CimInstance Win32_Process | ForEach-Object { '{0} {1}' -f $_.ProcessId, $_.CommandLine }`,
          15_000,
        )
      : await execFileAsync("/bin/ps", ["-axo", "pid=,command="], {
          maxBuffer: PROCESS_LIST_BUFFER,
        });
    return parseProcessList(stdout).find(
      (entry) => entry.pid !== process.pid && matchesCommandLine(entry.command, markers),
    )?.pid;
  } catch {
    return undefined;
  }
}

async function focusMacTerminalForPid(pid: number): Promise<boolean> {
  let tty: string | undefined;
  try {
    const { stdout } = await execFileAsync("/bin/ps", ["-p", String(pid), "-o", "tty="]);
    tty = ttyDevicePath(stdout);
  } catch {
    return false;
  }
  if (!tty) return false;
  const script = [
    `const tty = ${JSON.stringify(tty)};`,
    `let focused = false;`,
    `try {`,
    `  const terminal = Application("Terminal");`,
    `  if (terminal.running()) {`,
    `    for (const window of terminal.windows()) {`,
    `      for (const tab of window.tabs()) {`,
    `        if (tab.tty() !== tty) continue;`,
    `        window.selectedTab = tab;`,
    `        window.index = 1;`,
    `        terminal.activate();`,
    `        focused = true;`,
    `      }`,
    `    }`,
    `  }`,
    `} catch (error) {}`,
    `if (!focused) {`,
    `  try {`,
    `    const iterm = Application("iTerm");`,
    `    if (iterm.running()) {`,
    `      for (const window of iterm.windows()) {`,
    `        for (const tab of window.tabs()) {`,
    `          for (const session of tab.sessions()) {`,
    `            if (session.tty() !== tty) continue;`,
    `            iterm.select(session);`,
    `            iterm.select(tab);`,
    `            iterm.select(window);`,
    `            iterm.activate();`,
    `            focused = true;`,
    `          }`,
    `        }`,
    `      }`,
    `    }`,
    `  } catch (error) {}`,
    `}`,
    `focused ? "focused" : "missing";`,
  ].join("\n");
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", [
      "-l",
      "JavaScript",
      "-e",
      script,
    ]);
    return stdout.trim() === "focused";
  } catch {
    return false;
  }
}

async function focusWindowsTerminalForPid(pid: number): Promise<boolean> {
  // Console apps hosted by Windows Terminal expose a hidden pseudoconsole
  // window whose root owner is the real terminal window; classic conhost
  // windows are visible directly.
  const script = [
    `$ErrorActionPreference = 'Stop'`,
    `Add-Type -Namespace Raygent -Name Native -MemberDefinition @'`,
    `[DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();`,
    `[DllImport("kernel32.dll", SetLastError = true)] public static extern bool AttachConsole(uint dwProcessId);`,
    `[DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();`,
    `[DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);`,
    `[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);`,
    `[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);`,
    `[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd, int nCmdShow);`,
    `[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);`,
    `[DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr hwnd, bool altTab);`,
    `'@`,
    `[Raygent.Native]::FreeConsole() | Out-Null`,
    `if (-not [Raygent.Native]::AttachConsole(${pid})) { exit 2 }`,
    `$window = [Raygent.Native]::GetConsoleWindow()`,
    `[Raygent.Native]::FreeConsole() | Out-Null`,
    `if ($window -eq [IntPtr]::Zero) { exit 2 }`,
    `if (-not [Raygent.Native]::IsWindowVisible($window)) {`,
    `  $owner = [Raygent.Native]::GetAncestor($window, 3)`,
    `  if ($owner -eq [IntPtr]::Zero -or $owner -eq $window) { exit 2 }`,
    `  $window = $owner`,
    `}`,
    `if ([Raygent.Native]::IsIconic($window)) { [Raygent.Native]::ShowWindowAsync($window, 9) | Out-Null }`,
    `[Raygent.Native]::SwitchToThisWindow($window, $true)`,
    `[Raygent.Native]::SetForegroundWindow($window) | Out-Null`,
    `exit 0`,
  ].join("\n");
  try {
    await execPowershellScript(script, 15_000);
    return true;
  } catch {
    return false;
  }
}

export async function focusTerminalForPid(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  return isWindows ? focusWindowsTerminalForPid(pid) : focusMacTerminalForPid(pid);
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
