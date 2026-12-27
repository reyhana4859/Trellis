import { getAgentConfig } from "../config.ts";
import { getLLMProvider } from "../llm/provider.ts";
import { withUsageContext } from "../telemetry.ts";
import type { SpecialistExecutionRecord } from "../types.ts";

export interface ReflectionCritique {
  score: number;
  passed: boolean;
  strengths: string[];
  issues: string[];
  revised_answer: string;
  applied_revision: boolean;
  threshold: number;
}

const REFLECTION_SCHEMA = {
  type: "object",
  properties: {
    score: {
      type: "number",
      description: "Quality score between 0 and 1 evaluating accuracy, completeness, and clarity.",
    },
    strengths: {
      type: "array",
      items: { type: "string" },
      description: "Short list of what the draft gets right.",
    },
    issues: {
      type: "array",
      items: { type: "string" },
      description: "Concrete gaps, inaccuracies, or clarity problems found.",
    },
    revised_answer: {
      type: "string",
      description: "Improved answer fixing all listed issues. If no fixes are needed, repeat the draft cleanly.",
    },
  },
  required: ["score", "strengths", "issues", "revised_answer"],
};

export function normalizeCritique(
  raw: Partial<{ score: number; strengths: string[]; issues: string[]; revised_answer: string }>,
  draft: string,
  threshold = 0.78,
): ReflectionCritique {
  const numericScore = Number.isFinite(raw.score)
    ? Math.max(0, Math.min(1, Number(raw.score)))
    : 0.8;
  const issues = Array.isArray(raw.issues)
    ? raw.issues.filter((i): i is string => typeof i === "string" && Boolean(i.trim()))
    : [];
  const strengths = Array.isArray(raw.strengths)
    ? raw.strengths.filter((s): s is string => typeof s === "string" && Boolean(s.trim()))
    : [];
  const candidate = typeof raw.revised_answer === "string" && raw.revised_answer.trim()
    ? raw.revised_answer.trim()
    : draft;
  const passed = numericScore >= threshold && issues.length === 0;
  const applied_revision = !passed && candidate !== draft.trim();
  return {
    score: Number(numericScore.toFixed(2)),
    passed,
    strengths,
    issues,
    revised_answer: applied_revision ? candidate : draft,
    applied_revision,
    threshold,
  };
}

export async function runReflectionCritique(input: {
  runId: string;
  userInput: string;
  draftAnswer: string;
  specialistResults: SpecialistExecutionRecord[];
  threshold?: number;
}): Promise<ReflectionCritique> {
  const cfg = getAgentConfig("reviewer");
  const provider = getLLMProvider(cfg.provider);
  const threshold = input.threshold ?? 0.78;

  const evidence = input.specialistResults
    .map((r) => `[${r.step_id} / ${r.agent_display_name}] (${r.status}): ${r.output.slice(0, 600)}`)
    .join("\n\n");

  const raw = await withUsageContext({ runId: input.runId, agent: "reviewer:reflect" }, () =>
    provider.generateStructuredJson<{
      score: number;
      strengths: string[];
      issues: string[];
      revised_answer: string;
    }>({
      provider: cfg.provider,
      model: cfg.model,
      systemInstruction:
        "You are Trellis's Phase 8 Self-Critique Reviewer. Audit the draft final answer strictly against the user request and specialist evidence. Flag any unsupported claims, missed requirements, or arithmetic errors, and supply a cleaner revised_answer if score < 0.78 or issues exist.",
      prompt: `User Request:\n${input.userInput}\n\nSpecialist Evidence:\n${evidence}\n\nDraft Final Answer:\n${input.draftAnswer}`,
      schema: REFLECTION_SCHEMA,
    }),
  );

  return normalizeCritique(raw, input.draftAnswer, threshold);
}
