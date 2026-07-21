export type ClaudeRateLimitInfo = {
  status: "allowed" | "allowed_warning" | "rejected" | string;
  rateLimitType?: string;
  displayName?: string;
  utilization?: number;
  resetsAt?: number;
  severity?: string;
  isActive?: boolean;
  overageStatus?: string;
  overageResetsAt?: number;
  overageDisabledReason?: string;
};

export function parseClaudeRateLimitEvent(
  event: Record<string, unknown>,
): ClaudeRateLimitInfo | null {
  if (event.type !== "rate_limit_event") return null;
  const raw = event.rate_limit_info;
  if (!raw || typeof raw !== "object") return null;
  const info = raw as Record<string, unknown>;
  if (typeof info.status !== "string") return null;
  const number = (snake: string, camel: string): number | undefined => {
    const value = info[snake] ?? info[camel];
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  };
  const string = (snake: string, camel: string): string | undefined => {
    const value = info[snake] ?? info[camel];
    return typeof value === "string" ? value : undefined;
  };
  return {
    status: info.status,
    rateLimitType: string("rate_limit_type", "rateLimitType"),
    utilization: number("utilization", "utilization"),
    resetsAt: number("resets_at", "resetsAt"),
    overageStatus: string("overage_status", "overageStatus"),
    overageResetsAt: number("overage_resets_at", "overageResetsAt"),
    overageDisabledReason: string("overage_disabled_reason", "overageDisabledReason"),
  };
}
