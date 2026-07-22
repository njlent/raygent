import assert from "node:assert/strict";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { usageDashboardMarkdown } from "../src/agents/usage-dashboard";
import {
  usageVisualDimensions,
  usageVisualDisplayDimensions,
  usageVisualMarkdown,
  versionedUsageVisualPath,
} from "../src/agents/usage-visual-types";
import { formatDurationMinutes, usageReportMarkdown } from "../src/agents/usage";
import { parseClaudeRateLimitEvent } from "../src/claude/quota-types";
import {
  claudeOAuthUsageToRateLimits,
  fetchClaudeOAuthUsage,
  readClaudeCredentials,
} from "../src/claude/oauth-usage";
import { summarizeClaudeUsageRecords } from "../src/claude/usage";
import { AppServerClient } from "../src/codex/app-server-client";
import { codexUsageReportFromClient } from "../src/codex/usage";

test("formats common quota windows", () => {
  assert.equal(formatDurationMinutes(300), "5 hours");
  assert.equal(formatDurationMinutes(10_080), "1 week");
  assert.equal(formatDurationMinutes(20_160), "2 weeks");
});

test("reads Claude OAuth credentials from the current macOS keychain service", async () => {
  let keychainArgs: string[] = [];
  const credentials = await readClaudeCredentials({
    homeDirectory: "/missing",
    macOS: true,
    username: "tester",
    readCredentialFile: async () => {
      throw new Error("missing");
    },
    readKeychain: async (args) => {
      keychainArgs = args;
      return {
        stdout: JSON.stringify({ claudeAiOauth: { accessToken: "fixture" } }),
      };
    },
  });

  assert.deepEqual(keychainArgs, [
    "find-generic-password",
    "-a",
    "tester",
    "-w",
    "-s",
    "Claude Code-credentials",
  ]);
  assert.equal(credentials.accessToken, "fixture");
});

test("renders usage visuals at a platform-appropriate dashboard width", () => {
  const windowsDimensions = usageVisualDisplayDimensions("win32");
  const markdown = usageVisualMarkdown(
    "/tmp/usage bar.svg",
    windowsDimensions.width,
    windowsDimensions.progressHeight,
    "75% remaining",
    "abc123",
  );

  assert.deepEqual(usageVisualDimensions, {
    width: 1_200,
    progressHeight: 20,
    seriesHeight: 180,
  });
  assert.deepEqual(windowsDimensions, {
    width: 420,
    progressHeight: 7,
    seriesHeight: 64,
  });
  assert.deepEqual(usageVisualDisplayDimensions("darwin"), usageVisualDimensions);
  const expectedDestination = pathToFileURL("/tmp/usage bar.svg");
  expectedDestination.searchParams.set("raycast-width", "420");
  expectedDestination.searchParams.set("raycast-height", "7");
  expectedDestination.searchParams.set("v", "abc123");
  assert.equal(markdown, `![75% remaining](${expectedDestination.href})`);
});

test("uses content-versioned usage visual paths to bypass the local image cache", () => {
  const first = versionedUsageVisualPath("/tmp/codex-quota-progress.svg", "first");
  const second = versionedUsageVisualPath("/tmp/codex-quota-progress.svg", "second");

  assert.equal(first, "/tmp/codex-quota-progress-first.svg");
  assert.equal(second, "/tmp/codex-quota-progress-second.svg");
  assert.notEqual(first, second);
});

test("renders quota bars and recent activity as an agent dashboard", () => {
  const now = Date.parse("2026-07-21T10:00:00.000Z");
  const markdown = usageDashboardMarkdown(
    {
      id: "codex",
      title: "Codex",
      subtitle: "Account usage",
      updatedAt: now,
      groups: [
        {
          id: "codex-quota",
          title: "Account quota",
          subtitle: "Live quota",
          availability: "available",
          metrics: [
            {
              title: "Weekly",
              value: "25% used · 75% remaining",
              progress: {
                usedPercent: 25,
                remainingPercent: 75,
                resetsAt: now / 1_000 + 7_200,
              },
            },
          ],
        },
        {
          id: "codex-activity",
          title: "Account usage",
          subtitle: "Token activity",
          availability: "available",
          metrics: [{ title: "Lifetime tokens", value: "1,000" }],
          series: [
            { label: "2026-07-20", value: 10 },
            { label: "2026-07-21", value: 20 },
          ],
        },
      ],
    },
    { progress: {}, series: {} },
    now,
  );

  assert.match(markdown, /███████████████░░░░░/);
  assert.match(markdown, /75% left/);
  assert.match(markdown, /Resets in 2h/);
  assert.match(markdown, /Recent activity/);
  assert.match(markdown, /2026-07-20 – 2026-07-21/);
});

test("uses compact vertical spacing around quota visuals", () => {
  const now = Date.parse("2026-07-21T10:00:00.000Z");
  const markdown = usageDashboardMarkdown(
    {
      id: "codex",
      title: "Codex",
      subtitle: "Account usage",
      updatedAt: now,
      groups: [
        {
          id: "codex-quota",
          title: "Account quota",
          subtitle: "Live quota",
          availability: "available",
          metrics: [
            {
              title: "Weekly",
              value: "25% used · 75% remaining",
              progress: { usedPercent: 25, remainingPercent: 75 },
            },
          ],
        },
      ],
    },
    {
      progress: { "codex:codex-quota:0": "![quota](file:///quota.svg)" },
      series: {},
    },
    now,
  );

  assert.match(
    markdown,
    /\*\*Weekly\*\* {2}\n!\[quota\]\(file:\/\/\/quota\.svg\) {2}\n\*\*75% left\*\*/,
  );
});

test("deduplicates repeated Claude stream records while preserving token categories", () => {
  const repeated = {
    requestId: "request-1",
    sessionId: "session-1",
    timestamp: "2026-07-21T10:00:00.000Z",
    message: {
      id: "message-1",
      role: "assistant",
      model: "claude-test",
      usage: {
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 40,
        server_tool_use: { web_search_requests: 2 },
      },
    },
  };
  const summary = summarizeClaudeUsageRecords([
    repeated,
    repeated,
    { ...repeated, sessionId: "session-2", requestId: undefined, message: { role: "user" } },
  ]);

  assert.equal(summary.sessions, 2);
  assert.equal(summary.responses, 1);
  assert.equal(summary.inputTokens, 10);
  assert.equal(summary.outputTokens, 20);
  assert.equal(summary.cacheReadTokens, 30);
  assert.equal(summary.cacheCreationTokens, 40);
  assert.equal(summary.webSearches, 2);
  assert.deepEqual(summary.dailyTokens, { "2026-07-21": 100 });
});

test("parses Claude quota events emitted by stream-json", () => {
  assert.deepEqual(
    parseClaudeRateLimitEvent({
      type: "rate_limit_event",
      rate_limit_info: {
        status: "allowed_warning",
        rate_limit_type: "five_hour",
        utilization: 0.72,
        resets_at: 1_800_000_000,
      },
    }),
    {
      status: "allowed_warning",
      rateLimitType: "five_hour",
      utilization: 0.72,
      resetsAt: 1_800_000_000,
      overageStatus: undefined,
      overageResetsAt: undefined,
      overageDisabledReason: undefined,
    },
  );
});

test("maps live Claude account limits including model-scoped weekly quota", () => {
  const cache = claudeOAuthUsageToRateLimits(
    {
      limits: [
        {
          kind: "session",
          percent: 17,
          severity: "normal",
          resets_at: "2026-07-21T18:59:59.000Z",
          is_active: true,
        },
        {
          kind: "weekly_all",
          percent: 3,
          severity: "normal",
          resets_at: "2026-07-23T17:59:59.000Z",
        },
        {
          kind: "weekly_scoped",
          percent: 6,
          severity: "normal",
          resets_at: "2026-07-23T17:59:59.000Z",
          scope: { model: { display_name: "Fable" } },
        },
      ],
    },
    123,
  );

  assert.equal(cache.updatedAt, 123);
  assert.equal(cache.windows.session.displayName, "Session");
  assert.equal(cache.windows.session.utilization, 0.17);
  assert.equal(cache.windows.weekly_all.displayName, "Weekly");
  assert.equal(cache.windows["weekly_scoped:fable"].displayName, "Fable only");
  assert.equal(cache.windows["weekly_scoped:fable"].utilization, 0.06);
});

test("reads Claude usage with an existing OAuth credential", async () => {
  let authorization = "";
  const usage = await fetchClaudeOAuthUsage({
    credentials: { accessToken: "test-token" },
    fetcher: async (_input, init) => {
      authorization = init.headers.Authorization;
      return {
        ok: true,
        status: 200,
        json: async () => ({ five_hour: { utilization: 17 } }),
      };
    },
  });

  assert.equal(authorization, "Bearer test-token");
  assert.equal(usage.five_hour?.utilization, 17);
});

test("renders all Codex quota and account usage values", async () => {
  const client = {
    readAccountRateLimits: async () => ({
      rateLimits: {
        limitId: "codex",
        planType: "pro",
        primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1_800_000_000 },
        secondary: { usedPercent: 40, windowDurationMins: 10_080, resetsAt: 1_800_100_000 },
        credits: { hasCredits: true, unlimited: false, balance: "12.50" },
      },
      rateLimitResetCredits: { availableCount: 2, credits: [] },
    }),
    readAccountUsage: async () => ({
      summary: {
        lifetimeTokens: 1_000_000,
        peakDailyTokens: 200_000,
        longestRunningTurnSec: 600,
        currentStreakDays: 3,
        longestStreakDays: 5,
      },
      dailyUsageBuckets: [{ startDate: "2026-07-20", tokens: 12_345 }],
    }),
  } as unknown as AppServerClient;

  const report = await codexUsageReportFromClient(client);
  const markdown = usageReportMarkdown([report]);
  assert.match(markdown, /25% used · 75% remaining/);
  assert.match(markdown, /40% used · 60% remaining/);
  assert.match(markdown, /Earned quota resets:\*\* 2/);
  assert.match(markdown, /Lifetime tokens:\*\* 1[.,]000[.,]000/);
  assert.match(markdown, /2026-07-20/);
});
