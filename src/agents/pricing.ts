export type ApiTokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
};

export type ApiCostEstimate = {
  usd: number;
  model: string;
};

type TokenRates = {
  input: number;
  output: number;
  cachedInput?: number;
  cacheWriteInput?: number;
  thresholdTokens?: number;
  longContext?: Omit<TokenRates, "thresholdTokens" | "longContext">;
};

const perMillion = (value: number) => value / 1_000_000;
export const API_PRICING_CHECKED_ON = "2026-08-25";

// Standard processing, USD per token.
const openAIPrices: Record<string, TokenRates> = {
  "gpt-5.6-sol": {
    input: perMillion(4),
    cachedInput: perMillion(0.4),
    cacheWriteInput: perMillion(5),
    output: perMillion(20),
    thresholdTokens: 272_000,
    longContext: {
      input: perMillion(8),
      cachedInput: perMillion(0.8),
      cacheWriteInput: perMillion(10),
      output: perMillion(30),
    },
  },
  "gpt-5.6-terra": {
    input: perMillion(2),
    cachedInput: perMillion(0.2),
    cacheWriteInput: perMillion(2.5),
    output: perMillion(12),
    thresholdTokens: 272_000,
    longContext: {
      input: perMillion(4),
      cachedInput: perMillion(0.4),
      cacheWriteInput: perMillion(5),
      output: perMillion(18),
    },
  },
  "gpt-5.6-luna": {
    input: perMillion(0.2),
    cachedInput: perMillion(0.02),
    cacheWriteInput: perMillion(0.25),
    output: perMillion(1.2),
    thresholdTokens: 272_000,
    longContext: {
      input: perMillion(0.4),
      cachedInput: perMillion(0.04),
      cacheWriteInput: perMillion(0.5),
      output: perMillion(1.8),
    },
  },
  "gpt-5.5": {
    input: perMillion(5),
    cachedInput: perMillion(0.5),
    output: perMillion(30),
    thresholdTokens: 272_000,
    longContext: {
      input: perMillion(10),
      cachedInput: perMillion(1),
      output: perMillion(45),
    },
  },
  "gpt-5.5-pro": { input: perMillion(30), output: perMillion(180) },
  "gpt-5.4": {
    input: perMillion(2.5),
    cachedInput: perMillion(0.25),
    output: perMillion(15),
    thresholdTokens: 272_000,
    longContext: {
      input: perMillion(5),
      cachedInput: perMillion(0.5),
      output: perMillion(22.5),
    },
  },
  "gpt-5.4-mini": {
    input: perMillion(0.75),
    cachedInput: perMillion(0.075),
    output: perMillion(4.5),
  },
  "gpt-5.4-nano": {
    input: perMillion(0.2),
    cachedInput: perMillion(0.02),
    output: perMillion(1.25),
  },
  "gpt-5.4-pro": { input: perMillion(30), output: perMillion(180) },
  "gpt-5.3-codex": {
    input: perMillion(1.75),
    cachedInput: perMillion(0.175),
    output: perMillion(14),
  },
  "gpt-5.2": {
    input: perMillion(1.75),
    cachedInput: perMillion(0.175),
    output: perMillion(14),
  },
  "gpt-5.2-pro": { input: perMillion(21), output: perMillion(168) },
  "gpt-5.1": {
    input: perMillion(1.25),
    cachedInput: perMillion(0.125),
    output: perMillion(10),
  },
  "gpt-5": {
    input: perMillion(1.25),
    cachedInput: perMillion(0.125),
    output: perMillion(10),
  },
  "gpt-5-mini": {
    input: perMillion(0.25),
    cachedInput: perMillion(0.025),
    output: perMillion(2),
  },
  "gpt-5-nano": {
    input: perMillion(0.05),
    cachedInput: perMillion(0.005),
    output: perMillion(0.4),
  },
  "gpt-5-pro": { input: perMillion(15), output: perMillion(120) },
};

const openAIAliases: Record<string, string> = {
  "gpt-5.6": "gpt-5.6-sol",
  "gpt-5-codex": "gpt-5",
  "gpt-5.1-codex": "gpt-5.1",
  "gpt-5.1-codex-max": "gpt-5.1",
  "gpt-5.1-codex-mini": "gpt-5-mini",
  "gpt-5.2-codex": "gpt-5.2",
};

function normalizeOpenAIModel(raw: string): string {
  let model = raw
    .trim()
    .toLowerCase()
    .replace(/^openai\//, "");
  model = openAIAliases[model] ?? model;
  if (openAIPrices[model]) return model;
  const undated = model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
  return openAIAliases[undated] ?? undated;
}

export function estimateOpenAICost(
  rawModel: string,
  usage: ApiTokenUsage,
): ApiCostEstimate | undefined {
  const model = normalizeOpenAIModel(rawModel);
  const base = openAIPrices[model];
  if (!base) return undefined;
  const input = Math.max(0, usage.inputTokens);
  const cached = Math.min(input, Math.max(0, usage.cachedInputTokens ?? 0));
  const cacheWrite = Math.min(input - cached, Math.max(0, usage.cacheWriteInputTokens ?? 0));
  const uncached = input - cached - cacheWrite;
  const rates =
    base.thresholdTokens && input > base.thresholdTokens && base.longContext
      ? base.longContext
      : base;
  return {
    model,
    usd:
      uncached * rates.input +
      cached * (rates.cachedInput ?? rates.input) +
      cacheWrite * (rates.cacheWriteInput ?? rates.input) +
      Math.max(0, usage.outputTokens) * rates.output,
  };
}

type ClaudeFamily = "fable-5" | "haiku-4.5" | "opus-4" | "opus-5" | "sonnet-4" | "sonnet-5";

const claudePrices: Record<ClaudeFamily, TokenRates> = {
  "fable-5": { input: perMillion(10), output: perMillion(50) },
  "opus-5": { input: perMillion(5), output: perMillion(25) },
  "opus-4": { input: perMillion(5), output: perMillion(25) },
  "sonnet-5": { input: perMillion(2), output: perMillion(10) },
  "sonnet-4": { input: perMillion(3), output: perMillion(15) },
  "haiku-4.5": { input: perMillion(1), output: perMillion(5) },
};

function claudeFamily(raw: string): ClaudeFamily | undefined {
  const model = raw
    .trim()
    .toLowerCase()
    .replace(/^anthropic[./]/, "");
  if (/claude-fable-5/.test(model)) return "fable-5";
  if (/claude-opus-5/.test(model)) return "opus-5";
  if (/claude-opus-4-(5|6|7|8)/.test(model)) return "opus-4";
  if (/claude-sonnet-5/.test(model)) return "sonnet-5";
  if (/claude-sonnet-4(-|$)/.test(model)) return "sonnet-4";
  if (/claude-haiku-4-5/.test(model)) return "haiku-4.5";
  return undefined;
}

export function estimateAnthropicCost(
  rawModel: string,
  usage: ApiTokenUsage,
): ApiCostEstimate | undefined {
  const family = claudeFamily(rawModel);
  if (!family) return undefined;
  const rates = claudePrices[family];
  const cacheReadRate = rates.input * 0.1;
  const cacheWriteRate = rates.input * 1.25;
  return {
    model: rawModel,
    usd:
      Math.max(0, usage.inputTokens) * rates.input +
      Math.max(0, usage.cachedInputTokens ?? 0) * cacheReadRate +
      Math.max(0, usage.cacheWriteInputTokens ?? 0) * cacheWriteRate +
      Math.max(0, usage.outputTokens) * rates.output,
  };
}
