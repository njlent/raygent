import assert from "node:assert/strict";
import test from "node:test";

import {
  applyDesktopPatches,
  desktopThreadKey,
  effectiveDesktopDetailStatus,
  isDesktopThreadFollowed,
  shouldRetainDesktopFollow,
} from "../src/codex/desktop-ipc-client";
import type { DesktopConversationState, ThreadStatus } from "../src/codex/types";

test("applies Codex desktop object and array patches", () => {
  const state: DesktopConversationState = {
    id: "thread-1",
    threadRuntimeStatus: { type: "idle" },
    requests: [{ id: 1, method: "first", params: {} }],
  };

  const result = applyDesktopPatches(state, [
    {
      op: "replace",
      path: ["threadRuntimeStatus"],
      value: { type: "active", activeFlags: [] },
    },
    {
      op: "add",
      path: ["requests", 1],
      value: { id: 2, method: "second", params: {} },
    },
    { op: "remove", path: ["requests", 0] },
  ]);

  assert.deepEqual(result.threadRuntimeStatus, { type: "active", activeFlags: [] });
  assert.deepEqual(
    result.requests?.map((request) => request.id),
    [2],
  );
});

test("creates missing patch containers", () => {
  const state: DesktopConversationState = { id: "thread-1" };

  applyDesktopPatches(state, [
    {
      op: "add",
      path: ["turnHistory", "history", "entitiesByKey", "turn-1"],
      value: { status: "inProgress", items: [] },
    },
  ]);

  assert.equal(state.turnHistory?.history?.entitiesByKey?.["turn-1"]?.status, "inProgress");
});

test("creates missing arrays when a numeric patch segment follows", () => {
  const state = { id: "thread-1" } as DesktopConversationState & {
    queue?: Array<{ value: string }>;
  };

  applyDesktopPatches(state, [{ op: "add", path: ["queue", 0], value: { value: "first" } }]);

  assert.ok(Array.isArray(state.queue));
  assert.equal(state.queue?.[0]?.value, "first");
});

test("rejects late desktop snapshots after a thread is unfollowed", () => {
  const followed = new Map<string, number>([["current", 1]]);

  assert.equal(isDesktopThreadFollowed(followed, "current"), true);
  followed.delete("current");
  assert.equal(isDesktopThreadFollowed(followed, "current"), false);
});

test("keeps identical remote and local thread ids isolated", () => {
  assert.notEqual(
    desktopThreadKey("thread-1"),
    desktopThreadKey("thread-1", "remote-control:host"),
  );
  assert.equal(desktopThreadKey("thread-1"), "local\0thread-1");
});

test("retains desktop following only while a task is active", () => {
  assert.equal(shouldRetainDesktopFollow({ type: "active", activeFlags: [] }), true);
  assert.equal(shouldRetainDesktopFollow({ type: "idle" }), false);
  assert.equal(shouldRetainDesktopFollow({ type: "systemError" }), false);
});

test("preserves launched attention status until live desktop state arrives", () => {
  const approval: ThreadStatus = { type: "active", activeFlags: ["waitingOnApproval"] };

  assert.deepEqual(effectiveDesktopDetailStatus({ type: "idle" }, undefined, approval), approval);
  assert.deepEqual(effectiveDesktopDetailStatus({ type: "idle" }, { type: "idle" }, approval), {
    type: "idle",
  });
});
