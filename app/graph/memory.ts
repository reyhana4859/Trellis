import type { GraphMessage, GraphPlanStep, StepResult } from "./state.ts";

const MAX_CONTEXT_CHARS = 12_000;
const MAX_RECENT_MESSAGES = 8;
const MAX_RESULT_CHARS = 2_500;

function clip(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, Math.max(0, limit - 24))}\n...[truncated]`;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Build bounded prompt context without mutating or discarding the full graph state.
 * Only explicitly declared dependencies are treated as authoritative step outputs.
 */
export function buildShortTermContext(input: {
  userTask: string;
  step: GraphPlanStep;
  messages: GraphMessage[];
  dependencies: StepResult[];
}): string {
  const recentMessages = input.messages.slice(-MAX_RECENT_MESSAGES);
  const messageBlock = recentMessages.map(message =>
    `[${message.role}] ${clip(message.content, 1_200)}`
  ).join("\n");

  const dependencyBlock = input.dependencies.map(result => {
    const summary = clip(result.summary || result.output, 700);
    const data = clip(safeJson(result.data), MAX_RESULT_CHARS);
    return [
      `Step: ${result.step_id} | Agent: ${result.agent} | Status: ${result.status}`,
      `Summary: ${summary}`,
      `Data: ${data}`,
    ].join("\n");
  }).join("\n\n");

  const sections = [
    `USER TASK\n${input.userTask}`,
    `CURRENT STEP\nID: ${input.step.step_id}\nTitle: ${input.step.title}\nAssigned task: ${input.step.subtask}`,
    messageBlock ? `RECENT CONVERSATION\n${messageBlock}` : "",
    dependencyBlock ? `REQUIRED EARLIER RESULTS\n${dependencyBlock}` : "",
  ].filter(Boolean);

  return clip(sections.join("\n\n---\n\n"), MAX_CONTEXT_CHARS);
}
