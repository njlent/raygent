import assert from "node:assert/strict";
import test from "node:test";

import {
  matchesCommandLine,
  parseProcessList,
  parseProcessWorkingDirectory,
  selectGhosttyTerminal,
  ttyDevicePath,
} from "../src/agents/terminal";

test("parses ps-style process listings with padded pids", () => {
  const output = [
    "  312 /opt/homebrew/bin/codex resume 0198aa11-2c",
    "45678 C:\\Program Files\\nodejs\\node.exe codex.js resume 0198aa11-2c",
    "  999 ",
    "not-a-pid line",
    "",
  ].join("\n");

  assert.deepEqual(parseProcessList(output), [
    { pid: 312, command: "/opt/homebrew/bin/codex resume 0198aa11-2c" },
    { pid: 45678, command: "C:\\Program Files\\nodejs\\node.exe codex.js resume 0198aa11-2c" },
  ]);
});

test("matches command lines case-insensitively against every marker", () => {
  const command = "C:\\Users\\dev\\AppData\\npm\\node.exe Codex.js resume 0198AA11-2C";
  assert.equal(matchesCommandLine(command, ["codex", "0198aa11-2c"]), true);
  assert.equal(matchesCommandLine(command, ["codex", "another-thread"]), false);
  assert.equal(matchesCommandLine(command, []), false);
});

test("normalizes macOS tty names into device paths", () => {
  assert.equal(ttyDevicePath("ttys003\n"), "/dev/ttys003");
  assert.equal(ttyDevicePath("/dev/ttys012"), "/dev/ttys012");
  assert.equal(ttyDevicePath("??"), undefined);
  assert.equal(ttyDevicePath("-"), undefined);
  assert.equal(ttyDevicePath("  "), undefined);
});

test("reads a process working directory from lsof field output", () => {
  assert.equal(
    parseProcessWorkingDirectory("p44739\nfcwd\nn/Users/test/project\n"),
    "/Users/test/project",
  );
});

test("selects the unique Ghostty terminal using cwd and title", () => {
  const terminals = [
    { id: "one", name: "Other task", cwd: "/Users/test/project" },
    { id: "two", name: "✳ Fix session discovery", cwd: "/Users/test/project" },
    { id: "three", name: "Fix session discovery", cwd: "/Users/test/other" },
  ];

  assert.deepEqual(
    selectGhosttyTerminal(terminals, {
      cwd: "/Users/test/project",
      title: "Fix session discovery",
    }),
    terminals[1],
  );
  assert.equal(selectGhosttyTerminal(terminals, { cwd: "/Users/test/project" }), undefined);
  assert.deepEqual(selectGhosttyTerminal(terminals, { cwd: "/Users/test/other" }), terminals[2]);
});
