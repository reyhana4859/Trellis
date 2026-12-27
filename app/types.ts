export type LLMProviderName = "gemini" | "openai" | "anthropic";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  module: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface AgentConfig {
  name: string;
  display_name: string;
  role: string;
  description: string;
  provider: LLMProviderName;
  model: string;
  tools: string[];
  system_prompt: string;
}

export interface AgentsYamlConfig {
  defaults: {
    provider: LLMProviderName;
    model: string;
    max_iterations: number;
  };
  agents: Record<string, AgentConfig>;
}

export interface ToolYamlEntry {
  name: string;
  display_name: string;
  category: string;
  enabled: boolean;
  risk_level: "low" | "medium" | "high";
  description: string;
}

export interface ToolsYamlConfig {
  tools: Record<string, ToolYamlEntry>;
}

export interface ToolParameterSchema {
  type: "object";
  properties: Record<
    string,
    {
      type: "string" | "number" | "integer" | "boolean" | "array" | "object";
      description: string;
      enum?: string[];
    }
  >;
  required?: string[];
}

export interface ToolExecutionResult {
  ok: boolean;
  output: unknown;
  error?: string;
  duration_ms: number;
}

export interface ToolDefinition {
  name: string;
  display_name: string;
  category: string;
  description: string;
  parameters: ToolParameterSchema;
  execute: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface ToolCallTrace {
  id: string;
  iteration: number;
  tool_name: string;
  arguments: Record<string, unknown>;
  result: unknown;
  ok: boolean;
  error?: string;
  duration_ms: number;
  timestamp: string;
}

export interface AgentTraceStep {
  id: string;
  type: "thought" | "tool_call" | "tool_result" | "final_answer" | "error";
  iteration: number;
  agent: string;
  summary: string;
  data?: unknown;
  duration_ms?: number;
  timestamp: string;
}

export interface ActionProposalDraft { action: string; args: Record<string, unknown>; confidence?: number | null; }

export interface AgentRunResult {
  run_id: string;
  agent: string;
  agent_display_name: string;
  provider: LLMProviderName;
  model: string;
  task: string;
  status: "completed" | "failed";
  final_answer: string;
  iterations: number;
  tool_calls: ToolCallTrace[];
  steps: AgentTraceStep[];
  duration_ms: number;
  created_at: string;
  error?: string;
  action_proposals?: ActionProposalDraft[];
}

export type SpecialistName = "researcher" | "coder" | "reviewer";

export interface PlanSubtask {
  step_id: string;
  title: string;
  subtask: string;
  assigned_agent: SpecialistName;
  rationale: string;
  depends_on: string[];
  status: "pending" | "running" | "completed" | "failed";
}

export interface SpecialistExecutionRecord {
  step_id: string;
  title: string;
  assigned_agent: SpecialistName;
  agent_display_name: string;
  subtask: string;
  rationale: string;
  status: "completed" | "failed";
  output: string;
  tool_calls: ToolCallTrace[];
  iterations: number;
  duration_ms: number;
  started_at: string;
  completed_at: string;
  error?: string;
}

export type TaskLifecycleStatus =
  | "planning"
  | "delegated"
  | "synthesizing"
  | "completed"
  | "failed";

export interface OrchestrationEvent {
  id: string;
  run_id: string;
  timestamp: string;
  phase:
    | "supervisor_plan"
    | "delegation"
    | "parallel_batch"
    | "tool_call"
    | "specialist_result"
    | "supervisor_synthesis"
    | "reflection"
    | "completed"
    | "error";
  agent: string;
  action: string;
  summary: string;
  detail?: unknown;
}

export interface TaskUsageSummary {
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
}

export interface TaskReflectionSummary {
  score: number;
  passed: boolean;
  strengths: string[];
  issues: string[];
  applied_revision: boolean;
  threshold: number;
}

export interface SupervisorTaskRecord {
  id: string;
  mode: "supervisor" | "single_agent";
  user_input: string;
  status: TaskLifecycleStatus;
  current_agent: string;
  plan_summary: string;
  plan: PlanSubtask[];
  specialist_results: SpecialistExecutionRecord[];
  tool_calls_count: number;
  result: string;
  events: OrchestrationEvent[];
  duration_ms: number;
  created_at: string;
  completed_at?: string;
  error?: string;
  parallel_waves?: string[][];
  reflection?: TaskReflectionSummary;
  usage?: TaskUsageSummary;
}
