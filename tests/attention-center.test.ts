import assert from "node:assert/strict";
import test from "node:test";

import {
  effectiveAttentionStatus,
  selectAttentionEntries,
  updateRecentActivity,
  type AttentionActivityEntry,
} from "../src/agents/attention";

function entry(
  key: string,
  updatedAt: number,
  status: AttentionActivityEntry["status"],
): AttentionActivityEntry {
  return { key, updatedAt, status };
}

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
