import assert from "node:assert/strict";
import test from "node:test";

import {
  conversationMessages,
  fileChangeStats,
  hiddenActivityCount,
  renderHiddenActivityMarkdown,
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

test("bounds large activity reports to recent, truncated details", () => {
  const thread = threadWithItems(
    Array.from({ length: 250 }, (_, index) => ({
      type: "commandExecution" as const,
      command: `command-${index}`,
      status: "completed",
      aggregatedOutput: `${index}:${"x".repeat(4_000)}`,
    })),
  );

  const report = renderHiddenActivityMarkdown(thread);

  assert.ok(report.length < 500_000);
  assert.match(report, /Showing the latest \d+ of 250 hidden events/);
  assert.match(report, /command-249/);
  assert.doesNotMatch(report, /command-0 ·/);

  const largeDetail = renderHiddenActivityMarkdown(
    threadWithItems([
      {
        type: "commandExecution",
        command: "large-output",
        status: "completed",
        aggregatedOutput: "x".repeat(100_000),
      },
    ]),
  );
  assert.ok(largeDetail.length < 30_000);
  assert.match(largeDetail, /\[truncated\]/);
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
