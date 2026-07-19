import assert from "node:assert/strict";
import test from "node:test";

import {
  conversationMessages,
  fileChangeStats,
  hiddenActivityCount,
} from "../src/codex/conversation";
import { effectiveDesktopListStatus } from "../src/codex/desktop-ipc-client";
import type { CodexThread } from "../src/codex/types";

function threadWithItems(items: CodexThread["turns"][number]["items"]): CodexThread {
  return {
    id: "thread-1",
    parentThreadId: null,
    preview: "Test thread",
    createdAt: 1,
    updatedAt: 2,
    recencyAt: 2,
    status: { type: "idle" },
    cwd: "/tmp/project",
    source: "appServer",
    name: "Test thread",
    modelProvider: "openai",
    turns: [
      {
        id: "turn-1",
        items,
        status: "completed",
        error: null,
        startedAt: 1,
        completedAt: 2,
        durationMs: 1_000,
      },
    ],
  };
}

test("keeps tool activity out of the newest-first chat feed", () => {
  const thread = threadWithItems([
    { type: "userMessage", content: [{ type: "text", text: "Build it" }] },
    { type: "commandExecution", command: "npm test", status: "completed" },
    { type: "agentMessage", text: "Done." },
    {
      type: "fileChange",
      status: "completed",
      changes: [{ path: "/tmp/project/a.ts", kind: { type: "add" }, diff: "one\ntwo\n" }],
    },
  ]);

  assert.deepEqual(
    conversationMessages(thread).map((message) => [message.role, message.text]),
    [
      ["assistant", "Done."],
      ["user", "Build it"],
    ],
  );
  assert.equal(hiddenActivityCount(thread), 2);
});

test("summarizes unique files and changed lines", () => {
  const thread = threadWithItems([
    {
      type: "fileChange",
      changes: [
        { path: "/tmp/project/new.ts", kind: { type: "add" }, diff: "one\ntwo\n" },
        {
          path: "/tmp/project/edit.ts",
          kind: { type: "update" },
          diff: "@@ -1,2 +1,2 @@\n-old\n+new\n same\n",
        },
        { path: "/tmp/project/old.ts", kind: { type: "delete" }, diff: "gone\n" },
      ],
    },
  ]);

  assert.deepEqual(fileChangeStats(thread), { files: 3, additions: 3, deletions: 2 });
});

test("keeps the lightweight last-known desktop status after unfocus", () => {
  const thread = threadWithItems([]);
  thread.status = { type: "notLoaded" };

  assert.deepEqual(effectiveDesktopListStatus(thread.status, undefined, { type: "idle" }), {
    type: "idle",
  });

  assert.deepEqual(
    effectiveDesktopListStatus(
      thread.status,
      { type: "active", activeFlags: [] },
      { type: "idle" },
    ),
    {
      type: "active",
      activeFlags: [],
    },
  );

  thread.status = { type: "systemError" };
  assert.deepEqual(effectiveDesktopListStatus(thread.status, undefined, { type: "idle" }), {
    type: "systemError",
  });
});
