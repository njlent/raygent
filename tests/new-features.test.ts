import assert from "node:assert/strict";
import test from "node:test";

import { exportThreadMarkdown, handoffPrompt } from "../src/agents/export";
import { projectName } from "../src/agents/platform";
import { repositoryWebUrl } from "../src/agents/repository";
import { parseClaudeCapabilities, parseClaudeStreamLine } from "../src/claude/runner";
import { approvalDetails } from "../src/codex/approval";
import { parseWindowsCodexPackageLocation } from "../src/codex/app-server-client";
import { userInput } from "../src/codex/controller";

test("parses the install location of the Windows Codex app package", () => {
  assert.equal(
    parseWindowsCodexPackageLocation(
      "\r\nC:\\Program Files\\WindowsApps\\OpenAI.Codex_26.715.8383.0_x64__2p2nqsd0c76g0\r\n",
    ),
    "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.715.8383.0_x64__2p2nqsd0c76g0",
  );
  assert.equal(parseWindowsCodexPackageLocation("\r\n"), undefined);
});

test("builds native Codex image and file context", () => {
  assert.deepEqual(userInput("Review these", ["/tmp/screen.png", "/tmp/spec.md"]), [
    { type: "text", text: "Review these", text_elements: [] },
    { type: "localImage", path: "/tmp/screen.png" },
    { type: "mention", name: "spec.md", path: "/tmp/spec.md" },
  ]);
});

test("builds native Codex context from Windows paths", () => {
  assert.deepEqual(userInput("Review these", ["C:\\work\\screen.PNG", "C:\\work\\spec.md"]), [
    { type: "text", text: "Review these", text_elements: [] },
    { type: "localImage", path: "C:\\work\\screen.PNG" },
    { type: "mention", name: "spec.md", path: "C:\\work\\spec.md" },
  ]);
  assert.equal(projectName("C:\\work\\raygent"), "raygent");
});

test("parses partial and final Claude stream events", () => {
  const first = parseClaudeStreamLine(
    JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { text: "Hel" } },
    }),
    "",
  );
  const second = parseClaudeStreamLine(
    JSON.stringify({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { text: "lo" } },
    }),
    first.partial,
  );
  const final = parseClaudeStreamLine(
    JSON.stringify({ type: "result", result: "Hello!" }),
    second.partial,
  );
  assert.equal(first.text, "Hel");
  assert.equal(second.text, "Hello");
  assert.equal(final.text, "Hello!");
});

test("discovers Claude models, efforts, and permissions from installed CLI help", () => {
  const capabilities = parseClaudeCapabilities(`
  --effort <level>                      Effort level
                                        (low, medium, high, xhigh)
  --model <model>                       Model alias (e.g. 'fable', 'opus', or 'sonnet')
  --permission-mode <mode>              Permission mode
                                        (choices: "acceptEdits", "bypassPermissions", "plan")
  --version                             Print version
`);

  assert.deepEqual(
    capabilities.models.map((option) => option.value),
    ["fable", "opus", "sonnet"],
  );
  assert.deepEqual(capabilities.efforts, ["low", "medium", "high", "xhigh"]);
  assert.deepEqual(
    capabilities.permissions.map((option) => option.value),
    ["acceptEdits", "bypassPermissions", "plan"],
  );
  assert.match(capabilities.permissions[1].title, /Dangerous/);
});

test("renders command approval context as structured markdown", () => {
  const details = approvalDetails(
    "item/commandExecution/requestApproval",
    {
      command: "/bin/zsh -lc 'npm test'",
      cwd: "/tmp/project",
      reason: "Run the project test suite",
      additionalPermissions: { network: { enabled: true } },
    },
    "Codex App",
  );

  assert.match(details.markdown, /^# Command Approval\n\n/);
  assert.match(details.markdown, /```shell\n\/bin\/zsh/);
  assert.match(details.markdown, /## Reason\n\nRun the project test suite/);
  assert.match(details.markdown, /## Working Directory/);
  assert.equal(details.summary, "/bin/zsh -lc 'npm test'");
});

test("exports conversation and compact handoff context", () => {
  const params = {
    title: "Fix parser",
    source: "Codex",
    cwd: "/tmp/project",
    messages: [
      { role: "assistant" as const, label: "Codex", text: "Done" },
      { role: "user" as const, label: "You", text: "Fix it" },
    ],
    repository: {
      root: "/tmp/project",
      branch: "feature/parser",
      dirty: true,
      status: "## feature/parser\n M parser.ts",
    },
  };
  assert.match(exportThreadMarkdown(params), /Branch: `feature\/parser`/);
  assert.match(handoffPrompt(params), /Working tree: has local changes/);
});

test("normalizes common git remotes for repository actions", () => {
  assert.equal(
    repositoryWebUrl("git@github.com:njlent/raygent.git"),
    "https://github.com/njlent/raygent",
  );
  assert.equal(
    repositoryWebUrl("https://github.com/njlent/raygent.git"),
    "https://github.com/njlent/raygent",
  );
});
