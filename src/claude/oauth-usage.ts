import { readFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";

import { execExecutable, isMacOS } from "../agents/platform";
import type { ClaudeRateLimitCache } from "./quota";

type ClaudeOAuthCredentials = {
  accessToken: string;
  expiresAt?: number;
};

type ClaudeCredentialDocument = {
  claudeAiOauth?: ClaudeOAuthCredentials;
};

export type ClaudeOAuthUsageWindow = {
  utilization?: number | null;
  resets_at?: string | null;
  limit_dollars?: number | null;
  used_dollars?: number | null;
  remaining_dollars?: number | null;
};

export type ClaudeOAuthUsageLimit = {
  kind?: string;
  group?: string;
  percent?: number;
  severity?: string;
  resets_at?: string | null;
  is_active?: boolean;
  scope?: {
    model?: { id?: string | null; display_name?: string | null } | null;
    surface?: string | null;
  } | null;
};

export type ClaudeOAuthUsage = {
  five_hour?: ClaudeOAuthUsageWindow | null;
  seven_day?: ClaudeOAuthUsageWindow | null;
  limits?: ClaudeOAuthUsageLimit[] | null;
  extra_usage?: {
    is_enabled?: boolean;
    monthly_limit?: number | null;
    used_credits?: number | null;
    utilization?: number | null;
    currency?: string | null;
    decimal_places?: number | null;
    disabled_reason?: string | null;
  } | null;
  spend?: {
    used?: { amount_minor?: number; currency?: string; exponent?: number } | null;
    limit?: { amount_minor?: number; currency?: string; exponent?: number } | null;
    percent?: number | null;
    enabled?: boolean;
    disabled_reason?: string | null;
  } | null;
  member_dashboard_available?: boolean;
};

type UsageFetch = (
  input: string,
  init: { headers: Record<string, string>; method: "GET" },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

type CredentialReadOptions = {
  homeDirectory?: string;
  macOS?: boolean;
  username?: string;
  readCredentialFile?: (path: string) => Promise<string>;
  readKeychain?: (args: string[]) => Promise<{ stdout: string }>;
};

function credentialDocument(value: string): ClaudeCredentialDocument | null {
  try {
    const parsed = JSON.parse(value) as ClaudeCredentialDocument;
    return typeof parsed.claudeAiOauth?.accessToken === "string" ? parsed : null;
  } catch {
    return null;
  }
}

export async function readClaudeCredentials(
  options: CredentialReadOptions = {},
): Promise<ClaudeOAuthCredentials> {
  const readCredentialFile = options.readCredentialFile ?? ((path) => readFile(path, "utf8"));
  try {
    const stored = credentialDocument(
      await readCredentialFile(
        join(options.homeDirectory ?? homedir(), ".claude", ".credentials.json"),
      ),
    );
    if (stored?.claudeAiOauth) return stored.claudeAiOauth;
  } catch {
    // Claude Code uses the macOS keychain instead of a file on some installations.
  }

  if (options.macOS ?? isMacOS) {
    try {
      const args = [
        "find-generic-password",
        "-a",
        options.username ?? process.env.USER ?? userInfo().username,
        "-w",
        "-s",
        "Claude Code-credentials",
      ];
      const { stdout } = options.readKeychain
        ? await options.readKeychain(args)
        : await execExecutable("/usr/bin/security", args, { timeout: 5_000 });
      const stored = credentialDocument(stdout.trim());
      if (stored?.claudeAiOauth) return stored.claudeAiOauth;
    } catch {
      // Report one generic error below without exposing keychain details.
    }
  }

  throw new Error("Claude Code local login was not found");
}

function epochSeconds(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp / 1_000 : undefined;
}

function labelForLimit(limit: ClaudeOAuthUsageLimit): string {
  if (limit.kind === "session") return "Session";
  if (limit.kind === "weekly_all") return "Weekly";
  if (limit.kind === "weekly_scoped") {
    const scope = limit.scope?.model?.display_name || limit.scope?.surface;
    return scope ? `${scope} only` : "Scoped weekly";
  }
  return (limit.kind || limit.group || "Plan quota")
    .replaceAll("_", " ")
    .replace(/(^|\s)\S/g, (character) => character.toUpperCase());
}

function cacheKey(limit: ClaudeOAuthUsageLimit, index: number): string {
  const scope = limit.scope?.model?.display_name || limit.scope?.model?.id || limit.scope?.surface;
  return [limit.kind || limit.group || `limit-${index}`, scope]
    .filter(Boolean)
    .join(":")
    .toLowerCase();
}

export function claudeOAuthUsageToRateLimits(
  usage: ClaudeOAuthUsage,
  updatedAt = Date.now(),
): ClaudeRateLimitCache {
  const limits = usage.limits?.filter((limit) => Number.isFinite(limit.percent)) ?? [];
  if (!limits.length) {
    for (const [kind, window, displayName] of [
      ["session", usage.five_hour, "Session"],
      ["weekly_all", usage.seven_day, "Weekly"],
    ] as const) {
      if (typeof window?.utilization !== "number") continue;
      limits.push({
        kind,
        percent: window.utilization,
        resets_at: window.resets_at,
        severity: "normal",
        is_active: true,
        scope: displayName === "Session" ? null : undefined,
      });
    }
  }

  return {
    updatedAt,
    windows: Object.fromEntries(
      limits.map((limit, index) => {
        const percent = limit.percent ?? 0;
        return [
          cacheKey(limit, index),
          {
            status: percent >= 100 ? "rejected" : percent >= 70 ? "allowed_warning" : "allowed",
            rateLimitType: limit.kind || limit.group,
            displayName: labelForLimit(limit),
            utilization: percent / 100,
            resetsAt: epochSeconds(limit.resets_at),
            severity: limit.severity,
            isActive: limit.is_active,
          },
        ];
      }),
    ),
  };
}

export async function fetchClaudeOAuthUsage(
  options: {
    credentials?: ClaudeOAuthCredentials;
    fetcher?: UsageFetch;
  } = {},
): Promise<ClaudeOAuthUsage> {
  const credentials = options.credentials ?? (await readClaudeCredentials());
  const fetcher = options.fetcher ?? (fetch as UsageFetch);
  let response: Awaited<ReturnType<UsageFetch>>;
  try {
    response = await fetcher("https://api.anthropic.com/api/oauth/usage", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${credentials.accessToken}`,
        Accept: "application/json",
        "anthropic-version": "2023-06-01",
      },
    });
  } catch {
    throw new Error("Unable to reach Claude's usage endpoint");
  }
  if (!response.ok) {
    if (response.status === 401) throw new Error("Claude Code login needs to be refreshed");
    throw new Error(`Claude usage endpoint returned HTTP ${response.status}`);
  }
  const parsed = await response.json();
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Claude returned an invalid usage response");
  }
  return parsed as ClaudeOAuthUsage;
}
