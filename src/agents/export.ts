import type { RepositoryContext } from "./repository";

type ExportMessage = { role: "user" | "assistant"; label: string; text: string };

export function exportThreadMarkdown(params: {
  title: string;
  source: string;
  cwd: string;
  messages: ExportMessage[];
  repository?: RepositoryContext | null;
}): string {
  const messages = [...params.messages].reverse();
  return [
    `# ${params.title}`,
    `- Agent: ${params.source}`,
    `- Project: \`${params.cwd}\``,
    params.repository ? `- Branch: \`${params.repository.branch}\`` : null,
    params.repository ? `- Working tree: ${params.repository.dirty ? "changed" : "clean"}` : null,
    "## Conversation",
    ...messages.map((message) => `### ${message.label}\n\n${message.text}`),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function handoffPrompt(params: {
  title: string;
  source: string;
  cwd: string;
  messages: ExportMessage[];
  repository?: RepositoryContext | null;
}): string {
  const recent = params.messages.slice(0, 8).reverse();
  return [
    `Continue the task “${params.title}” from ${params.source}.`,
    `Workspace: ${params.cwd}`,
    params.repository ? `Branch: ${params.repository.branch}` : null,
    params.repository
      ? `Working tree: ${params.repository.dirty ? "has local changes" : "clean"}`
      : null,
    "Recent conversation:",
    ...recent.map((message) => `${message.label}:\n${message.text}`),
    "Inspect current workspace state before changing files. Continue from the latest request.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
