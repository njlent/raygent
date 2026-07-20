import { execExecutable, findExecutable } from "./platform";
const CACHE_TTL_MS = 5_000;

export type RepositoryContext = {
  root: string;
  branch: string;
  dirty: boolean;
  status: string;
  remote?: string;
  remoteUrl?: string;
  lastCommit?: string;
};

const cache = new Map<string, { loadedAt: number; value: RepositoryContext | null }>();
let gitExecutable: Promise<string> | undefined;

function findGit(): Promise<string> {
  gitExecutable ??= findExecutable({ commands: ["git"] }).then((path) => {
    if (!path) throw new Error("Git executable not found");
    return path;
  });
  return gitExecutable;
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execExecutable(await findGit(), ["-C", cwd, ...args], {
    timeout: 5_000,
    maxBuffer: 1_024 * 1_024,
  });
  return stdout.trim();
}

export function repositoryWebUrl(remote: string): string | undefined {
  const ssh = remote.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (ssh) return `https://${ssh[1]}/${ssh[2].replace(/\.git$/, "")}`;
  if (/^https?:\/\//.test(remote)) return remote.replace(/\.git$/, "");
  return undefined;
}

export async function loadRepositoryContext(cwd: string): Promise<RepositoryContext | null> {
  const cached = cache.get(cwd);
  if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) return cached.value;
  try {
    const root = await git(cwd, ["rev-parse", "--show-toplevel"]);
    const [branch, status, remote, lastCommit] = await Promise.all([
      git(root, ["branch", "--show-current"]).then((value) => value || "detached HEAD"),
      git(root, ["status", "--short", "--branch"]),
      git(root, ["remote", "get-url", "origin"]).catch(() => ""),
      git(root, ["log", "-1", "--format=%h %s"]).catch(() => ""),
    ]);
    const value: RepositoryContext = {
      root,
      branch,
      dirty: status.split("\n").slice(1).some(Boolean),
      status,
      remote: remote || undefined,
      remoteUrl: remote ? repositoryWebUrl(remote) : undefined,
      lastCommit: lastCommit || undefined,
    };
    cache.set(cwd, { loadedAt: Date.now(), value });
    return value;
  } catch {
    cache.set(cwd, { loadedAt: Date.now(), value: null });
    return null;
  }
}

export function renderRepositoryMarkdown(repository: RepositoryContext): string {
  return [
    "# Repository context",
    `- Root: \`${repository.root}\``,
    `- Branch: \`${repository.branch}\``,
    `- Working tree: **${repository.dirty ? "changed" : "clean"}**`,
    repository.lastCommit ? `- Latest commit: ${repository.lastCommit}` : null,
    repository.remote ? `- Remote: ${repository.remote}` : null,
    `## Git status\n\n\`\`\`text\n${repository.status || "Clean"}\n\`\`\``,
  ]
    .filter(Boolean)
    .join("\n\n");
}
