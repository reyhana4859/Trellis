import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import type { LLMProviderName } from "./types.ts";

export interface ModelPricing {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export interface UsageRecord {
  id: string;
  run_id: string;
  agent: string;
  provider: LLMProviderName;
  model: string;
  operation: "tool_turn" | "structured_json" | "text";
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  estimated: boolean;
  duration_ms: number;
  timestamp: string;
}

export interface UsageContext {
  runId: string;
  agent?: string;
}

export interface UsageBreakdownRow {
  key: string;
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  avg_duration_ms: number;
  estimated_calls: number;
}

export interface UsageSummary {
  totals: {
    calls: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
    avg_duration_ms: number;
  };
  by_agent: UsageBreakdownRow[];
  by_run: UsageBreakdownRow[];
  recent: UsageRecord[];
  pricing_usd_per_million: Record<string, ModelPricing>;
}

const MAX_RECORDS = 1000;
const usageContextStorage = new AsyncLocalStorage<UsageContext>();
const records: UsageRecord[] = [];

const DEFAULT_PRICING: ModelPricing = {
  inputPerMillionUsd: 0.3,
  outputPerMillionUsd: 1.5,
};

const MODEL_PRICING: Record<string, ModelPricing> = {
  "gemini-helium": { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 },
  "gemini-2.5-flash": { inputPerMillionUsd: 0.3, outputPerMillionUsd: 2.5 },
  "gemini-2.5-pro": { inputPerMillionUsd: 1.25, outputPerMillionUsd: 10.0 },
  "gpt-4o-mini": { inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  "gpt-4o": { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10.0 },
  "claude-3-5-sonnet": { inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 },
};

export function getModelPricing(model: string): ModelPricing {
  const normalized = model.toLowerCase();
  for (const [key, pricing] of Object.entries(MODEL_PRICING)) {
    if (normalized.includes(key)) return pricing;
  }
  return DEFAULT_PRICING;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function calculateCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const pricing = getModelPricing(model);
  const inputCost = (promptTokens / 1_000_000) * pricing.inputPerMillionUsd;
  const outputCost = (completionTokens / 1_000_000) * pricing.outputPerMillionUsd;
  return Number((inputCost + outputCost).toFixed(6));
}

export function withUsageContext<T>(context: UsageContext, fn: () => Promise<T>): Promise<T> {
  return usageContextStorage.run(context, fn);
}

export function getCurrentUsageContext(): UsageContext | undefined {
  return usageContextStorage.getStore();
}

export function recordLLMUsage(input: {
  run_id?: string;
  agent?: string;
  provider: LLMProviderName;
  model: string;
  operation: UsageRecord["operation"];
  prompt_tokens: number;
  completion_tokens: number;
  estimated: boolean;
  duration_ms: number;
}): UsageRecord {
  const ctx = getCurrentUsageContext();
  const promptTokens = Math.max(0, Math.round(input.prompt_tokens));
  const completionTokens = Math.max(0, Math.round(input.completion_tokens));
  const record: UsageRecord = {
    id: `use_${crypto.randomBytes(4).toString("hex")}`,
    run_id: input.run_id || ctx?.runId || "unscoped",
    agent: input.agent || ctx?.agent || "system",
    provider: input.provider,
    model: input.model,
    operation: input.operation,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
    estimated_cost_usd: calculateCostUsd(input.model, promptTokens, completionTokens),
    estimated: input.estimated,
    duration_ms: Math.max(0, Math.round(input.duration_ms)),
    timestamp: new Date().toISOString(),
  };

  records.push(record);
  if (records.length > MAX_RECORDS) {
    records.splice(0, records.length - MAX_RECORDS);
  }
  return record;
}

function aggregateBy(items: UsageRecord[], pickKey: (r: UsageRecord) => string): UsageBreakdownRow[] {
  const map = new Map<
    string,
    {
      calls: number;
      prompt: number;
      completion: number;
      cost: number;
      duration: number;
      estimatedCalls: number;
    }
  >();

  for (const r of items) {
    const k = pickKey(r);
    const cur = map.get(k) ?? { calls: 0, prompt: 0, completion: 0, cost: 0, duration: 0, estimatedCalls: 0 };
    cur.calls += 1;
    cur.prompt += r.prompt_tokens;
    cur.completion += r.completion_tokens;
    cur.cost += r.estimated_cost_usd;
    cur.duration += r.duration_ms;
    if (r.estimated) cur.estimatedCalls += 1;
    map.set(k, cur);
  }

  return Array.from(map.entries())
    .map(([key, agg]) => ({
      key,
      calls: agg.calls,
      prompt_tokens: agg.prompt,
      completion_tokens: agg.completion,
      total_tokens: agg.prompt + agg.completion,
      estimated_cost_usd: Number(agg.cost.toFixed(6)),
      avg_duration_ms: agg.calls ? Math.round(agg.duration / agg.calls) : 0,
      estimated_calls: agg.estimatedCalls,
    }))
    .sort((a, b) => b.estimated_cost_usd - a.estimated_cost_usd || b.total_tokens - a.total_tokens);
}

export function getUsageSummary(): UsageSummary {
  let prompt = 0;
  let completion = 0;
  let cost = 0;
  let duration = 0;

  for (const r of records) {
    prompt += r.prompt_tokens;
    completion += r.completion_tokens;
    cost += r.estimated_cost_usd;
    duration += r.duration_ms;
  }

  return {
    totals: {
      calls: records.length,
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
      estimated_cost_usd: Number(cost.toFixed(6)),
      avg_duration_ms: records.length ? Math.round(duration / records.length) : 0,
    },
    by_agent: aggregateBy(records, (r) => r.agent),
    by_run: aggregateBy(records, (r) => r.run_id).slice(0, 30),
    recent: [...records].reverse().slice(0, 40),
    pricing_usd_per_million: MODEL_PRICING,
  };
}

export function getRunUsage(runId: string): {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
} {
  let calls = 0;
  let prompt = 0;
  let completion = 0;
  let cost = 0;
  for (const r of records) {
    if (r.run_id !== runId) continue;
    calls += 1;
    prompt += r.prompt_tokens;
    completion += r.completion_tokens;
    cost += r.estimated_cost_usd;
  }
  return {
    calls,
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    estimated_cost_usd: Number(cost.toFixed(6)),
  };
}

export function clearUsageTelemetry(): void {
  records.length = 0;
}
