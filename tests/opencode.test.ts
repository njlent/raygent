import assert from "node:assert/strict";
import test from "node:test";

import {
  openCodeFileStats,
  parseOpenCodeJson,
  parseOpenCodeExport,
  renderOpenCodeActivity,
  sameOpenCodeThreadSnapshot,
} from "../src/opencode/history";
import {
  openCodeAppUrl,
  parseOpenCodeModelsVerbose,
  parseOpenCodeStreamLine,
  resolveWindowsNpmOpenCode,
} from "../src/opencode/runner";
import type { OpenCodeExport } from "../src/opencode/types";

test("parses OpenCode exports into newest-first chat, activity, and file totals", () => {
  const exported: OpenCodeExport = {
    info: {
      id: "ses_test",
      directory: "C:\\work\\project",
      title: "Fix parser",
      agent: "build",
      model: { providerID: "opencode", id: "test-model", variant: "high" },
      time: { created: 1_000, updated: 4_000 },
    },
    messages: [
      {
        info: { id: "user-1", role: "user", time: { created: 1_000 } },
        parts: [{ type: "text", text: '"Please fix it"' }],
      },
      {
        info: {
          id: "assistant-1",
          role: "assistant",
          parentID: "user-1",
          providerID: "opencode",
          modelID: "test-model",
          time: { created: 2_000, completed: 4_000 },
          finish: "stop",
        },
        parts: [
          { type: "reasoning", text: "Inspecting" },
          {
            type: "tool",
            tool: "edit",
            state: {
              status: "completed",
              title: "src/parser.ts",
              input: { filePath: "C:\\work\\project\\src\\parser.ts" },
              output: "Edit applied successfully.",
              metadata: {
                filediff: {
                  file: "C:\\work\\project\\src\\parser.ts",
                  additions: 2,
                  deletions: 1,
                  patch: "+fixed",
                },
              },
            },
          },
          { type: "text", text: "Fixed." },
        ],
      },
    ],
  };

  const thread = parseOpenCodeExport(exported);

  assert.equal(thread.cwd, "C:\\work\\project");
  assert.equal(thread.model, "opencode/test-model");
  assert.deepEqual(
    thread.messages.map((message) => [message.role, message.text]),
    [
      ["assistant", "Fixed."],
      ["user", "Please fix it"],
    ],
  );
  assert.deepEqual(openCodeFileStats(thread, "user-1"), {
    files: 1,
    additions: 2,
    deletions: 1,
  });
  assert.deepEqual(
    thread.activities.map((activity) => activity.label),
    ["Reasoning", "src/parser.ts"],
  );
  assert.match(renderOpenCodeActivity(thread), /src\\\\parser\.ts/);
});

test("marks an unfinished OpenCode assistant message active", () => {
  const thread = parseOpenCodeExport({
    info: { id: "ses_active", time: { created: 1_000, updated: 2_000 } },
    messages: [
      {
        info: { id: "assistant", role: "assistant", time: { created: 2_000 } },
        parts: [{ type: "reasoning", text: "Working" }],
      },
    ],
  });

  assert.deepEqual(thread.status, { type: "active", activeFlags: [] });
});

test("keeps unchanged OpenCode thread snapshots stable", () => {
  const thread = parseOpenCodeExport({
    info: { id: "ses_stable", time: { created: 1_000, updated: 2_000 } },
    messages: [],
  });
  assert.equal(sameOpenCodeThreadSnapshot(thread, { ...thread }), true);
  assert.equal(
    sameOpenCodeThreadSnapshot(thread, { ...thread, status: { type: "active", activeFlags: [] } }),
    false,
  );
  assert.equal(sameOpenCodeThreadSnapshot(thread, { ...thread, updatedAt: 3 }), false);
});

test("parses OpenCode models, variants, and stream events", () => {
  const capabilities = parseOpenCodeModelsVerbose(`opencode/model-a
{
  "name": "Model A",
  "variants": { "high": {}, "max": {} }
}
provider/model-b
{
  "name": "Model B",
  "variants": {}
}
`);

  assert.deepEqual(
    capabilities.models.map((model) => [model.value, model.title, model.efforts]),
    [
      ["opencode/model-a", "Model A (opencode)", ["high", "max"]],
      ["provider/model-b", "Model B (provider)", []],
    ],
  );
  assert.deepEqual(capabilities.efforts, ["high", "max"]);
  assert.deepEqual(
    parseOpenCodeStreamLine(
      JSON.stringify({
        type: "text",
        sessionID: "ses_test",
        part: { type: "text", text: "Done." },
      }),
    ),
    { sessionId: "ses_test", text: "Done.", activity: undefined },
  );
});

test("builds cross-platform OpenCode desktop deep links", () => {
  const url = new URL(openCodeAppUrl("C:\\work\\project", "Fix this"));
  assert.equal(url.hostname, "new-session");
  assert.equal(url.searchParams.get("directory"), "C:\\work\\project");
  assert.equal(url.searchParams.get("prompt"), "Fix this");
});

test("uses the native OpenCode binary behind Windows npm shims", () => {
  const shim = "C:\\Users\\test\\AppData\\Roaming\\npm\\opencode.cmd";
  assert.equal(
    resolveWindowsNpmOpenCode(shim, () => true),
    "C:\\Users\\test\\AppData\\Roaming\\npm\\node_modules\\opencode-ai\\bin\\opencode.exe",
  );
  assert.equal(
    resolveWindowsNpmOpenCode(shim, () => false),
    shim,
  );
  assert.equal(
    resolveWindowsNpmOpenCode("C:\\tools\\opencode.exe", () => true),
    "C:\\tools\\opencode.exe",
  );
});

test("parses BOM-prefixed OpenCode JSON and explains incomplete output", () => {
  assert.deepEqual(parseOpenCodeJson<{ ok: boolean }>('\uFEFF {"ok":true}\n', "test"), {
    ok: true,
  });
  assert.throws(
    () => parseOpenCodeJson("{", "history query"),
    /OpenCode history query returned invalid JSON:/,
  );
});
