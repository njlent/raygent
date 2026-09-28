import type { NewTaskSource, Preferences } from "../codex/types";
import type { AgentSource } from "./source";

export function isAgentSourceEnabled(preferences: Preferences, source: AgentSource): boolean {
  if (source === "codex-remote") return true;
  if (source === "codex-app") return preferences.enableCodexApp !== false;
  if (source === "codex-cli") return preferences.enableCodexCli !== false;
  if (source === "claude-code") return preferences.enableClaudeCode !== false;
  return preferences.enableOpenCode !== false;
}

export function isNewTaskSourceEnabled(preferences: Preferences, source: NewTaskSource): boolean {
  if (source === "claude") return isAgentSourceEnabled(preferences, "claude-code");
  if (source === "opencode-app" || source === "opencode-cli") {
    return isAgentSourceEnabled(preferences, "opencode");
  }
  return isAgentSourceEnabled(preferences, source);
}

export function enabledNewTaskSources(preferences: Preferences): NewTaskSource[] {
  return (
    ["codex-app", "codex-cli", "claude", "opencode-app", "opencode-cli"] as NewTaskSource[]
  ).filter((source) => isNewTaskSourceEnabled(preferences, source));
}

export function hasEnabledAgents(preferences: Preferences): boolean {
  return (
    preferences.enableCodexApp !== false ||
    preferences.enableCodexCli !== false ||
    preferences.enableClaudeCode !== false ||
    preferences.enableOpenCode !== false
  );
}
