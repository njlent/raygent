import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { CodexThread } from "./types";

export type CodexRemoteHostKind = "ssh" | "wsl" | "remote-control";

export type CodexRemoteThread = {
  hostId: string;
  hostKind: CodexRemoteHostKind;
  hostLabel: string;
  thread: CodexThread;
};

export function codexRemoteEntryKey(remote: Pick<CodexRemoteThread, "hostId" | "thread">): string {
  return `codex-remote:${remote.hostId}:${remote.thread.id}`;
}

type CatalogRow = {
  host_id: unknown;
  host_kind: unknown;
  thread_id: unknown;
  display_title: unknown;
  source_created_at: unknown;
  source_updated_at: unknown;
  cwd: unknown;
  source_kind: unknown;
  model_provider: unknown;
};

const HOST_PREFIXES: Record<CodexRemoteHostKind, string> = {
  ssh: "remote-ssh-discovered:",
  wsl: "remote-wsl:",
  "remote-control": "remote-control:",
};

function decodeHostId(hostId: string, hostKind: CodexRemoteHostKind): string | undefined {
  const prefix = HOST_PREFIXES[hostKind];
  if (!hostId.startsWith(prefix)) return undefined;
  try {
    return decodeURIComponent(hostId.slice(prefix.length)).trim() || undefined;
  } catch {
    return undefined;
  }
}

export function remoteHostLabel(hostId: string, hostKind: CodexRemoteHostKind): string {
  const decoded = decodeHostId(hostId, hostKind);
  if (hostKind === "ssh") return decoded ? `SSH: ${decoded}` : "SSH host";
  if (hostKind === "wsl") return decoded ? `WSL: ${decoded}` : "WSL";
  if (decoded && !/^[0-9a-f-]{24,}$/i.test(decoded)) return decoded;
  return "Remote host";
}

function isRemoteHostKind(value: unknown): value is CodexRemoteHostKind {
  return value === "ssh" || value === "wsl" || value === "remote-control";
}

export function remoteThreadFromCatalogRow(row: CatalogRow): CodexRemoteThread | undefined {
  if (
    typeof row.host_id !== "string" ||
    !isRemoteHostKind(row.host_kind) ||
    typeof row.thread_id !== "string" ||
    typeof row.display_title !== "string" ||
    typeof row.source_created_at !== "number" ||
    typeof row.source_updated_at !== "number"
  ) {
    return undefined;
  }

  const cwd = typeof row.cwd === "string" ? row.cwd : "";
  const source = typeof row.source_kind === "string" ? row.source_kind : "unknown";
  const modelProvider = typeof row.model_provider === "string" ? row.model_provider : "";
  return {
    hostId: row.host_id,
    hostKind: row.host_kind,
    hostLabel: remoteHostLabel(row.host_id, row.host_kind),
    thread: {
      id: row.thread_id,
      parentThreadId: null,
      preview: row.display_title,
      createdAt: row.source_created_at,
      updatedAt: row.source_updated_at,
      recencyAt: row.source_updated_at,
      status: { type: "notLoaded" },
      cwd,
      source,
      name: row.display_title,
      modelProvider,
      turns: [],
    },
  };
}

export function codexCatalogDatabasePaths(
  codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex"),
) {
  return ["codex.db", "codex-dev.db"]
    .map((name) => join(codexHome, "sqlite", name))
    .filter(existsSync);
}

function loadDatabase(path: string, limit: number): CodexRemoteThread[] {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const hasCatalog = database
      .prepare(
        "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'local_thread_catalog'",
      )
      .get();
    if (!hasCatalog) return [];

    const rows = database
      .prepare(
        `SELECT
          catalog.host_id,
          hosts.host_kind,
          catalog.thread_id,
          catalog.display_title,
          catalog.source_created_at,
          catalog.source_updated_at,
          catalog.cwd,
          catalog.source_kind,
          catalog.model_provider
        FROM local_thread_catalog AS catalog
        INNER JOIN local_thread_catalog_hosts AS hosts ON hosts.host_id = catalog.host_id
        WHERE catalog.missing_candidate = 0 AND hosts.host_kind != 'local'
        ORDER BY catalog.source_updated_at DESC
        LIMIT ?`,
      )
      .all(limit) as CatalogRow[];
    return rows.flatMap((row) => {
      const thread = remoteThreadFromCatalogRow(row);
      return thread ? [thread] : [];
    });
  } finally {
    database.close();
  }
}

export function loadCodexRemoteThreads(limit: number, codexHome?: string): CodexRemoteThread[] {
  const boundedLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 50;
  if (!boundedLimit) return [];
  const threads = codexCatalogDatabasePaths(codexHome).flatMap((path) =>
    loadDatabase(path, boundedLimit),
  );
  const deduplicated = new Map<string, CodexRemoteThread>();
  for (const remote of threads) {
    const key = `${remote.hostId}\0${remote.thread.id}`;
    const current = deduplicated.get(key);
    if (!current || current.thread.updatedAt < remote.thread.updatedAt)
      deduplicated.set(key, remote);
  }
  return [...deduplicated.values()]
    .sort((left, right) => right.thread.updatedAt - left.thread.updatedAt)
    .slice(0, boundedLimit);
}
