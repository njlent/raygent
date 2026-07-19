import assert from "node:assert/strict";
import test from "node:test";

import { sortNewestFirst } from "../src/agents/sort";
import { matchesThreadFilter } from "../src/agents/filter";

test("sorts mixed agent threads strictly by newest update", () => {
  const threads = [
    { id: "older-working-claude", updatedAt: 10, status: "working" },
    { id: "newest-idle-codex", updatedAt: 30, status: "idle" },
    { id: "middle-claude", updatedAt: 20, status: "idle" },
  ];

  assert.deepEqual(
    sortNewestFirst(threads).map((thread) => thread.id),
    ["newest-idle-codex", "middle-claude", "older-working-claude"],
  );
  assert.deepEqual(
    threads.map((thread) => thread.id),
    ["older-working-claude", "newest-idle-codex", "middle-claude"],
  );
});

test("keeps attention states out of the Working filter", () => {
  assert.equal(
    matchesThreadFilter(
      {
        source: "codex-app",
        status: { type: "active", activeFlags: ["waitingOnApproval"] },
      },
      "working",
    ),
    false,
  );
  assert.equal(
    matchesThreadFilter(
      { source: "claude-code", status: { type: "active", activeFlags: [] } },
      "working",
    ),
    true,
  );
});

test("filters project views by full working directory", () => {
  const entry = {
    source: "codex-cli" as const,
    status: { type: "idle" as const },
    cwd: "/tmp/project",
  };
  assert.equal(matchesThreadFilter(entry, "project:/tmp/project"), true);
  assert.equal(matchesThreadFilter(entry, "project:/tmp/other"), false);
});
