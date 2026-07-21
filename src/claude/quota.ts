import { LocalStorage } from "@raycast/api";

import type { ClaudeRateLimitInfo } from "./quota-types";
export type { ClaudeRateLimitInfo } from "./quota-types";

export type ClaudeRateLimitCache = {
  updatedAt: number;
  windows: Record<string, ClaudeRateLimitInfo>;
};

const STORAGE_KEY = "claude-rate-limit-cache-v1";
let writeQueue = Promise.resolve();

export async function loadClaudeRateLimits(): Promise<ClaudeRateLimitCache | null> {
  const stored = await LocalStorage.getItem<string>(STORAGE_KEY);
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as ClaudeRateLimitCache;
    return parsed && typeof parsed.updatedAt === "number" && parsed.windows ? parsed : null;
  } catch {
    return null;
  }
}

export function storeClaudeRateLimit(info: ClaudeRateLimitInfo): Promise<void> {
  writeQueue = writeQueue
    .catch(() => undefined)
    .then(async () => {
      const current = (await loadClaudeRateLimits()) ?? { updatedAt: 0, windows: {} };
      const key = info.rateLimitType || "current";
      const next: ClaudeRateLimitCache = {
        updatedAt: Date.now(),
        windows: { ...current.windows, [key]: info },
      };
      await LocalStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    });
  return writeQueue;
}

export function storeClaudeRateLimitCache(cache: ClaudeRateLimitCache): Promise<void> {
  writeQueue = writeQueue
    .catch(() => undefined)
    .then(() => LocalStorage.setItem(STORAGE_KEY, JSON.stringify(cache)));
  return writeQueue;
}
