import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  loadCodexRemoteThreads,
  remoteHostLabel,
  remoteThreadFromCatalogRow,
} from "../src/codex/remote-catalog";

test("maps ChatGPT remote catalog rows into Codex threads", () => {
  const remote = remoteThreadFromCatalogRow({
    host_id: "remote-ssh-discovered:devbox",
    host_kind: "ssh",
    thread_id: "thread-1",
    display_title: "Fix remote parser",
    source_created_at: 10,
    source_updated_at: 20,
    cwd: "/workspace/parser",
    source_kind: "appServer",
    model_provider: "openai",
  });

  assert.equal(remote?.hostLabel, "SSH: devbox");
  assert.equal(remote?.thread.id, "thread-1");
  assert.equal(remote?.thread.name, "Fix remote parser");
  assert.equal(remote?.thread.cwd, "/workspace/parser");
  assert.deepEqual(remote?.thread.status, { type: "notLoaded" });
});

test("keeps opaque remote-control environment ids out of labels", () => {
  assert.equal(
    remoteHostLabel("remote-control:019c025b-a611-7df1-a66e-dbcdd7573c2f", "remote-control"),
    "Remote host",
  );
  assert.equal(remoteHostLabel("remote-wsl:Ubuntu", "wsl"), "WSL: Ubuntu");
});

test("loads only remote hosts from the ChatGPT catalog", (t) => {
  const codexHome = mkdtempSync(join(tmpdir(), "raygent-remote-catalog-"));
  t.after(() => rmSync(codexHome, { recursive: true }));
  const sqliteDirectory = join(codexHome, "sqlite");
  mkdirSync(sqliteDirectory);
  const database = new DatabaseSync(join(sqliteDirectory, "codex.db"));
  database.exec(`
    CREATE TABLE local_thread_catalog_hosts (
      host_id TEXT PRIMARY KEY,
      host_kind TEXT NOT NULL
    );
    CREATE TABLE local_thread_catalog (
      host_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      display_title TEXT NOT NULL,
      source_created_at INTEGER NOT NULL,
      source_updated_at INTEGER NOT NULL,
      cwd TEXT,
      source_kind TEXT,
      model_provider TEXT,
      missing_candidate INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO local_thread_catalog_hosts VALUES
      ('local', 'local'),
      ('remote-ssh-discovered:devbox', 'ssh');
    INSERT INTO local_thread_catalog VALUES
      ('local', 'local-thread', 'Local', 1, 30, '/local', 'appServer', 'openai', 0),
      ('remote-ssh-discovered:devbox', 'remote-thread', 'Remote', 1, 20, '/remote', 'appServer', 'openai', 0),
      ('remote-ssh-discovered:devbox', 'missing-thread', 'Missing', 1, 40, '/remote', 'appServer', 'openai', 1);
  `);
  database.close();

  const threads = loadCodexRemoteThreads(10, codexHome);

  assert.equal(threads.length, 1);
  assert.equal(threads[0]?.thread.id, "remote-thread");
  assert.equal(threads[0]?.hostLabel, "SSH: devbox");
});
