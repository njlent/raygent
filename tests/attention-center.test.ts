import assert from "node:assert/strict";
import test from "node:test";

import {
  attentionThreadTarget,
  effectiveAttentionStatus,
  groupAttentionEntriesByProject,
  selectAttentionEntries,
  shouldOpenClaudeInTerminal,
  updateRecentActivity,
  visibleAttentionEntries,
  type AttentionActivityEntry,
} from "../src/agents/attention";

function entry(
  key: string,
  updatedAt: number,
  status: AttentionActivityEntry["status"],
): AttentionActivityEntry {
  return { key, updatedAt, status };
}

test("opens Attention Center threads in raygent by default", () => {
  assert.equal(attentionThreadTarget("codex-app"), "raygent");
  assert.equal(attentionThreadTarget("codex-cli", "raygent"), "raygent");
  assert.equal(attentionThreadTarget("claude-code"), "raygent");
  assert.equal(attentionThreadTarget("opencode"), "raygent");
});

test("routes Attention Center threads to their configured app or terminal", () => {
  assert.equal(attentionThreadTarget("codex-app", "agent"), "codex-app");
  assert.equal(attentionThreadTarget("codex-remote", "agent"), "codex-app");
  assert.equal(attentionThreadTarget("codex-cli", "agent"), "terminal");
  assert.equal(attentionThreadTarget("claude-code", "agent"), "terminal");
  assert.equal(attentionThreadTarget("opencode", "agent"), "terminal");
});

test("opens Claude attention requests in their terminal", () => {
  assert.equal(
    shouldOpenClaudeInTerminal("claude-code", {
      type: "active",
      activeFlags: ["waitingOnUserInput"],
    }),
    true,
  );
  assert.equal(
    shouldOpenClaudeInTerminal("claude-code", { type: "active", activeFlags: [] }),
    false,
  );
  assert.equal(
    shouldOpenClaudeInTerminal("codex-app", {
      type: "active",
      activeFlags: ["waitingOnApproval"],
    }),
    false,
  );
});

test("shows approval and working tasks as active", () => {
  const working = entry("working", 3, { type: "active", activeFlags: [] });
  const approval = entry("approval", 2, {
    type: "active",
    activeFlags: ["waitingOnApproval"],
  });
  const ready = entry("ready", 4, { type: "idle" });

  const selected = selectAttentionEntries([working, approval, ready], {}, 5);

  assert.deepEqual(
    selected.active.map((item) => item.key),
    ["approval", "working"],
  );
  assert.deepEqual(selected.recent, []);
});

test("prefers any authoritative active status over stale idle state", () => {
  assert.deepEqual(
    effectiveAttentionStatus(
      { type: "notLoaded" },
      {
        type: "active",
        activeFlags: ["waitingOnApproval"],
      },
    ),
    { type: "active", activeFlags: ["waitingOnApproval"] },
  );
  assert.deepEqual(
    effectiveAttentionStatus({ type: "active", activeFlags: [] }, { type: "idle" }),
    { type: "active", activeFlags: [] },
  );
});

test("keeps a configurable number of previously active tasks", () => {
  const active = entry("active", 4, { type: "active", activeFlags: [] });
  const first = entry("first", 3, { type: "idle" });
  const second = entry("second", 2, { type: "idle" });
  const neverActive = entry("never", 5, { type: "idle" });
  const recent = updateRecentActivity([active, first, second], { first: 3, second: 2 });

  assert.deepEqual(selectAttentionEntries([active, first, second, neverActive], recent, 1).recent, [
    first,
  ]);
  assert.deepEqual(selectAttentionEntries([active, first, second], recent, 0).recent, []);
});

test("keeps cached menu entries visible during a cold refresh", () => {
  const cached = [entry("cached", 1, { type: "active", activeFlags: [] })];
  const fresh = [entry("fresh", 2, { type: "idle" })];

  assert.equal(visibleAttentionEntries([], cached, true), cached);
  assert.equal(visibleAttentionEntries(fresh, cached, true), fresh);
  assert.equal(visibleAttentionEntries([], cached, false).length, 0);
});

test("groups visible attention tasks alphabetically by project", () => {
  const tasks = [
    { cwd: "/tmp/zeta", key: "zeta" },
    { cwd: "/tmp/alpha", key: "alpha-1" },
    { cwd: "/tmp/alpha", key: "alpha-2" },
  ];

  assert.deepEqual(
    groupAttentionEntriesByProject(tasks).map(([cwd, entries]) => [
      cwd,
      entries.map((item) => item.key),
    ]),
    [
      ["/tmp/alpha", ["alpha-1", "alpha-2"]],
      ["/tmp/zeta", ["zeta"]],
    ],
  );
});
