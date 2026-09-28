import assert from "node:assert/strict";
import test from "node:test";

import {
  enabledNewTaskSources,
  hasEnabledAgents,
  isAgentSourceEnabled,
} from "../src/agents/preferences";
import type { Preferences } from "../src/codex/types";

const defaults = { threadLimit: "50" } satisfies Preferences;

test("keeps every agent enabled when preferences are absent", () => {
  assert.equal(isAgentSourceEnabled(defaults, "codex-app"), true);
  assert.equal(isAgentSourceEnabled(defaults, "codex-cli"), true);
  assert.equal(isAgentSourceEnabled(defaults, "codex-remote"), true);
  assert.equal(isAgentSourceEnabled(defaults, "claude-code"), true);
  assert.equal(isAgentSourceEnabled(defaults, "opencode"), true);
});

test("keeps the dedicated remote command independent from local Codex App", () => {
  assert.equal(isAgentSourceEnabled({ ...defaults, enableCodexApp: false }, "codex-remote"), true);
});

test("filters new-task harnesses using agent preferences", () => {
  assert.deepEqual(
    enabledNewTaskSources({
      ...defaults,
      enableCodexApp: false,
      enableClaudeCode: false,
      enableOpenCode: false,
    }),
    ["codex-cli"],
  );
});

test("detects when every agent is disabled", () => {
  assert.equal(
    hasEnabledAgents({
      ...defaults,
      enableCodexApp: false,
      enableCodexCli: false,
      enableClaudeCode: false,
      enableOpenCode: false,
    }),
    false,
  );
});
