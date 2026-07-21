import assert from "node:assert/strict";
import test from "node:test";

import { usageDashboardMarkdown } from "../src/agents/usage-dashboard";
import { formatDurationMinutes, usageReportMarkdown } from "../src/agents/usage";
import { parseClaudeRateLimitEvent } from "../src/claude/quota-types";
import { summarizeClaudeUsageRecords } from "../src/claude/usage";
import { AppServerClient } from "../src/codex/app-server-client";
import { codexUsageReportFromClient } from "../src/codex/usage";

test("formats common quota windows", () => {
  assert.equal(formatDurationMinutes(300), "5 hours");
  assert.equal(formatDurationMinutes(10_080), "1 week");
  assert.equal(formatDurationMinutes(20_160), "2 weeks");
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
