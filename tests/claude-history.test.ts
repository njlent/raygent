import assert from "node:assert/strict";
import test from "node:test";

import {
  claudeFileStats,
  claudeProcessStartMatches,
  liveClaudeThreadStatus,
  parseClaudeHistory,
  renderClaudeActivity,
} from "../src/claude/history";
import type { ClaudeHistoryRecord, ClaudeThread } from "../src/claude/types";

test("parses Claude history into newest-first chat with hidden tools", () => {
  const records: ClaudeHistoryRecord[] = [
    { type: "ai-title", sessionId: "session-1", aiTitle: "Fix the parser" },
    {
      type: "user",
      sessionId: "session-1",
      uuid: "user-1",
      cwd: "/tmp/project",
      timestamp: "2026-07-18T10:00:00Z",
      message: { role: "user", content: "Please fix it" },
    },
    {
      type: "assistant",
      sessionId: "session-1",
      uuid: "assistant-1",
      cwd: "/tmp/project/nested",
      timestamp: "2026-07-18T10:01:00Z",
      message: {
        role: "assistant",
        model: "claude-test",
        content: [
          { type: "thinking", thinking: "hidden" },
          {
            type: "tool_use",
            id: "edit-1",
            name: "Edit",
            input: {
              file_path: "/tmp/project/a.ts",
              old_string: "old\n",
              new_string: "new\nmore\n",
            },
          },
          { type: "text", text: "Fixed." },
        ],
      },
    },
    {
      type: "user",
      sessionId: "session-1",
      uuid: "tool-result",
      timestamp: "2026-07-18T10:01:01Z",
      toolUseResult: { ok: true },
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "edit-1", content: "done" }],
      },
    },
  ];

  const thread = parseClaudeHistory(records, "/tmp/session-1.jsonl", 1, true);

  assert.equal(thread.title, "Fix the parser");
  assert.equal(thread.cwd, "/tmp/project/nested");
  assert.equal(thread.resumeCwd, "/tmp/project");
  assert.equal(thread.model, "claude-test");
  assert.equal(thread.status.type, "active");
  assert.deepEqual(
    thread.messages.map((message) => [message.role, message.text]),
    [
      ["assistant", "Fixed."],
      ["user", "Please fix it"],
    ],
  );
  assert.deepEqual(claudeFileStats(thread, "user-1"), {
    files: 1,
    additions: 2,
    deletions: 1,
    lineCountsKnown: true,
  });
  assert.deepEqual(
    thread.activities.map((activity) => activity.label),
    ["Reasoning", "Edit"],
  );
});

test("bounds Claude activity reports to recent events", () => {
  const thread: ClaudeThread = {
    id: "large-session",
    filePath: "/tmp/large-session.jsonl",
    title: "Large session",
    preview: "Large session",
    cwd: "/tmp/project",
    createdAt: 1,
    updatedAt: 2,
    status: { type: "idle" },
    openElsewhere: false,
    messages: [],
    activities: Array.from({ length: 250 }, (_, index) => ({
      turnId: `turn-${index}`,
      label: `Tool ${index}`,
      kind: "tool" as const,
      detail: `${index}:${"x".repeat(4_000)}`,
    })),
    fileChanges: [],
  };

  const report = renderClaudeActivity(thread);

  assert.ok(report.length < 500_000);
  assert.match(report, /Showing the latest \d+ of 250 hidden events/);
  assert.match(report, /Tool 249/);
  assert.doesNotMatch(report, /Tool 0\n/);
});

test("renders only the current Claude branch and counts changed lines", () => {
  const records: ClaudeHistoryRecord[] = [
    {
      type: "user",
      sessionId: "branched-session",
      uuid: "root",
      parentUuid: null,
      message: { content: "Start" },
    },
    {
      type: "assistant",
      uuid: "abandoned",
      parentUuid: "root",
      message: { content: [{ type: "text", text: "Old branch" }] },
    },
    {
      type: "user",
      uuid: "fork",
      parentUuid: "root",
      message: { content: "Try another way" },
    },
    {
      type: "assistant",
      uuid: "leaf",
      parentUuid: "fork",
      message: {
        content: [
          {
            type: "tool_use",
            id: "branch-edit",
            name: "Edit",
            input: {
              file_path: "/tmp/project/a.ts",
              old_string: "same\nold\nsame\n",
              new_string: "same\nnew\nsame\n",
            },
          },
          { type: "text", text: "New branch" },
        ],
      },
    },
    {
      type: "user",
      uuid: "result",
      parentUuid: "leaf",
      toolUseResult: { ok: true },
      message: {
        content: [{ type: "tool_result", tool_use_id: "branch-edit", content: "done" }],
      },
    },
  ];

  const thread = parseClaudeHistory(records, "/tmp/branched-session.jsonl", 1);

  assert.deepEqual(
    thread.messages.map((message) => message.text),
    ["New branch", "Try another way", "Start"],
  );
  assert.deepEqual(claudeFileStats(thread, "fork"), {
    files: 1,
    additions: 1,
    deletions: 1,
    lineCountsKnown: true,
  });
});

test("does not invent exact line totals for Write calls", () => {
  const thread = parseClaudeHistory(
    [
      {
        type: "user",
        sessionId: "write-session",
        uuid: "user",
        message: { content: "Write it" },
      },
      {
        type: "assistant",
        uuid: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "write-1",
              name: "Write",
              input: { file_path: "/tmp/project/a.ts", content: "one\ntwo\n" },
            },
          ],
        },
      },
      {
        type: "user",
        uuid: "write-result",
        toolUseResult: { ok: true },
        message: {
          content: [{ type: "tool_result", tool_use_id: "write-1", content: "done" }],
        },
      },
    ],
    "/tmp/write-session.jsonl",
    1,
  );

  assert.deepEqual(claudeFileStats(thread, "user"), {
    files: 1,
    additions: 0,
    deletions: 0,
    lineCountsKnown: false,
  });
});

test("preserves custom Claude titles and ignores failed edits", () => {
  const thread = parseClaudeHistory(
    [
      { type: "custom-title", customTitle: "My chosen title" },
      {
        type: "user",
        sessionId: "failed-edit",
        uuid: "user",
        message: { content: "Change it" },
      },
      {
        type: "assistant",
        uuid: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "failed-tool",
              name: "Edit",
              input: { file_path: "/tmp/a.ts", old_string: "old", new_string: "new" },
            },
          ],
        },
      },
      {
        type: "user",
        uuid: "result",
        toolUseResult: { error: true },
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "failed-tool",
              is_error: true,
              content: "failed",
            },
          ],
        },
      },
    ],
    "/tmp/failed-edit.jsonl",
    1,
  );

  assert.equal(thread.title, "My chosen title");
  assert.deepEqual(claudeFileStats(thread, "user"), {
    files: 0,
    additions: 0,
    deletions: 0,
    lineCountsKnown: true,
  });
});

test("keeps image-only turns and marks replace-all totals unknown", () => {
  const thread = parseClaudeHistory(
    [
      {
        type: "user",
        sessionId: "image-session",
        uuid: "image-user",
        message: { content: [{ type: "image", source: { type: "base64" } }] },
      },
      {
        type: "assistant",
        uuid: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "replace-all",
              name: "Edit",
              input: {
                file_path: "/tmp/a.ts",
                old_string: "old",
                new_string: "new",
                replace_all: true,
              },
            },
          ],
        },
      },
      {
        type: "user",
        uuid: "result",
        toolUseResult: { ok: true },
        message: {
          content: [{ type: "tool_result", tool_use_id: "replace-all", content: "done" }],
        },
      },
    ],
    "/tmp/image-session.jsonl",
    1,
  );

  assert.deepEqual(
    thread.messages.map((message) => message.text),
    ["[Image attachment]"],
  );
  assert.deepEqual(claudeFileStats(thread, "image-user"), {
    files: 1,
    additions: 0,
    deletions: 0,
    lineCountsKnown: false,
  });
});

test("does not display Claude compaction summaries as user messages", () => {
  const thread = parseClaudeHistory(
    [
      {
        type: "user",
        sessionId: "compact-session",
        uuid: "meta",
        isMeta: true,
        sourceToolUseID: "tool-1",
        message: { content: "Expanded slash-command instructions" },
      },
      {
        type: "user",
        sessionId: "compact-session",
        uuid: "summary",
        isCompactSummary: true,
        message: { content: "Internal generated context summary" },
      },
      {
        type: "user",
        uuid: "notification",
        promptSource: "system",
        origin: { kind: "task-notification" },
        message: { content: "Background task completed" },
      },
      {
        type: "user",
        uuid: "real-user",
        message: { content: "Continue please" },
      },
    ],
    "/tmp/compact-session.jsonl",
    1,
  );

  assert.deepEqual(
    thread.messages.map((message) => message.text),
    ["Continue please"],
  );
  assert.equal(thread.preview, "Continue please");
});

test("marks partial-line Edit totals unknown", () => {
  const thread = parseClaudeHistory(
    [
      {
        type: "user",
        sessionId: "partial-edit",
        uuid: "user",
        message: { content: "Change a word" },
      },
      {
        type: "assistant",
        uuid: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "partial",
              name: "Edit",
              input: { file_path: "/tmp/a.ts", old_string: "foo", new_string: "bar" },
            },
          ],
        },
      },
      {
        type: "user",
        uuid: "result",
        toolUseResult: { ok: true },
        message: { content: [{ type: "tool_result", tool_use_id: "partial" }] },
      },
    ],
    "/tmp/partial-edit.jsonl",
    1,
  );

  assert.deepEqual(claudeFileStats(thread, "user"), {
    files: 1,
    additions: 0,
    deletions: 0,
    lineCountsKnown: false,
  });
});

test("shows queued human prompts as their own turns", () => {
  const thread = parseClaudeHistory(
    [
      {
        type: "user",
        sessionId: "queued-session",
        uuid: "user",
        parentUuid: null,
        message: { content: "First prompt" },
      },
      {
        type: "assistant",
        uuid: "assistant",
        parentUuid: "user",
        message: { content: [{ type: "text", text: "Working" }] },
      },
      {
        type: "attachment",
        uuid: "queued",
        parentUuid: "assistant",
        attachment: {
          type: "queued_command",
          commandMode: "prompt",
          prompt: "One more thing",
        },
      },
    ],
    "/tmp/queued-session.jsonl",
    1,
  );

  assert.deepEqual(
    thread.messages.map((message) => [message.role, message.text]),
    [
      ["user", "One more thing"],
      ["assistant", "Working"],
      ["user", "First prompt"],
    ],
  );
});

test("keeps Claude sidechain messages out of the main conversation", () => {
  const thread = parseClaudeHistory(
    [
      {
        type: "user",
        sessionId: "sidechain-session",
        uuid: "root",
        parentUuid: null,
        message: { content: "Main prompt" },
      },
      {
        type: "assistant",
        uuid: "main",
        parentUuid: "root",
        message: { content: [{ type: "text", text: "Main response" }] },
      },
      {
        type: "user",
        uuid: "side",
        parentUuid: "main",
        isSidechain: true,
        message: { content: "Internal subagent prompt" },
      },
    ],
    "/tmp/sidechain-session.jsonl",
    1,
  );

  assert.deepEqual(
    thread.messages.map((message) => message.text),
    ["Main response", "Main prompt"],
  );
});

test("maps live session status onto thread status", () => {
  assert.deepEqual(liveClaudeThreadStatus(undefined), { type: "idle" });
  assert.deepEqual(liveClaudeThreadStatus(false), { type: "idle" });
  assert.deepEqual(liveClaudeThreadStatus(true), { type: "active", activeFlags: [] });
  assert.deepEqual(liveClaudeThreadStatus({ status: "busy" }), {
    type: "active",
    activeFlags: [],
  });
  assert.deepEqual(liveClaudeThreadStatus({ status: "compacting" }), {
    type: "active",
    activeFlags: [],
  });
  assert.deepEqual(liveClaudeThreadStatus({ status: "waiting" }), {
    type: "active",
    activeFlags: ["waitingOnUserInput"],
  });
  assert.deepEqual(liveClaudeThreadStatus({ status: "idle" }), { type: "idle" });
  assert.deepEqual(liveClaudeThreadStatus({ status: undefined }), {
    type: "active",
    activeFlags: [],
  });
});

test("matches Claude UTC session starts against local macOS process starts", () => {
  assert.equal(
    claudeProcessStartMatches(
      "Tue Jul 28 13:03:10 2026",
      new Date("2026-07-28T13:03:10Z").toString().replace(/ GMT.*$/, ""),
    ),
    true,
  );
  assert.equal(
    claudeProcessStartMatches(
      "Tue Jul 28 13:03:10 2026",
      new Date("2026-07-28T13:04:10Z").toString().replace(/ GMT.*$/, ""),
    ),
    false,
  );
});

test("shows a live session resting at the prompt as ready, not working", () => {
  const records: ClaudeHistoryRecord[] = [
    {
      type: "user",
      sessionId: "session-live-idle",
      uuid: "user-1",
      cwd: "/tmp/project",
      timestamp: "2026-07-18T10:00:00Z",
      message: { role: "user", content: "Hello" },
    },
  ];

  const openIdle = parseClaudeHistory(records, "/tmp/live-idle.jsonl", 1, { status: "idle" });
  assert.deepEqual(openIdle.status, { type: "idle" });
  assert.equal(openIdle.openElsewhere, true);

  const openBusy = parseClaudeHistory(records, "/tmp/live-idle.jsonl", 1, { status: "busy" });
  assert.deepEqual(openBusy.status, { type: "active", activeFlags: [] });
  assert.equal(openBusy.openElsewhere, true);

  const closed = parseClaudeHistory(records, "/tmp/live-idle.jsonl", 1);
  assert.deepEqual(closed.status, { type: "idle" });
  assert.equal(closed.openElsewhere, false);
});
