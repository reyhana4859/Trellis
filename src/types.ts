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

export interface AgentConfigItem {
  name: string;
  display_name: string;
  role: string;
  description: string;
  provider: LLMProviderName;
  model: string;
  tools: string[];
  system_prompt: string;
}

export interface ToolConfigItem {
  name: string;
  display_name: string;
  category: string;
  description: string;
  risk_level: string;
  enabled: boolean;
}

export interface HealthResponse {
  status: string;
  service: string;
  phases_completed: number[];
  uptime_seconds: number;
  config_loaded: boolean;
  config_loaded_at: string;
  agents_count: number;
  tools_count: number;
  default_provider: LLMProviderName;
  providers_available: Record<LLMProviderName, boolean>;
  timestamp: string;
}

export interface ConfigResponse {
  default_provider: LLMProviderName;
  providers_available: Record<LLMProviderName, boolean>;
  defaults: {
    provider: LLMProviderName;
    model: string;
    max_iterations: number;
  };
  agents: AgentConfigItem[];
  tools: ToolConfigItem[];
  raw_files: {
    agentsYaml: string;
    toolsYaml: string;
    dockerComposeYaml: string;
  };
  workspace_tree: string[];
  loaded_at: string;
}

export interface VerifyCheckItem {
  phase: number;
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface VerifyResponse {
  all_passed: boolean;
  verified_at: string;
  checks: VerifyCheckItem[];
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
  reflection?: {
    score: number;
    passed: boolean;
    strengths: string[];
    issues: string[];
    applied_revision: boolean;
    threshold: number;
  };
  usage?: {
    calls: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_usd: number;
  };
}

export type AuditEventType =
  | "task"
  | "plan"
  | "delegation"
  | "tool_call"
  | "memory"
  | "decision"
  | "escalation"
  | "queue"
  | "result"
  | "error";

export interface AuditEventRecord {
  id: string;
  run_id: string;
  thread_id?: string | null;
  agent: string;
  action: string;
  event_type: AuditEventType;
  input_summary: string;
  output_summary: string;
  detail?: unknown;
  duration_ms?: number | null;
  timestamp: string;
}

export interface AuditRunSummary {
  run_id: string;
  event_count: number;
  agents: string[];
  last_event_at: string;
  has_error: boolean;
  has_escalation: boolean;
  latest_action: string;
}

export type QueueJobMode = "guarded_graph" | "supervisor";
export type QueueJobStatus = "queued" | "running" | "pending_review" | "completed" | "failed";

export interface QueueJobRecord {
  id: string;
  run_id: string | null;
  thread_id: string;
  mode: QueueJobMode;
  task: string;
  status: QueueJobStatus;
  current_agent: string;
  final_result: string;
  error: string | null;
  duration_ms: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
}

export interface QueueStats {
  concurrency: number;
  queued: number;
  running: number;
  pending_review: number;
  completed: number;
  failed: number;
  total: number;
}

export interface MemoryFactRecord {
  fact_id: string;
  entity: string;
  entity_type: string;
  content: string;
  confidence: number;
  status?: string;
  source_run_id: string;
  created_at?: string;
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

export interface UsageSummaryResponse {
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
  pricing_usd_per_million: Record<string, { inputPerMillionUsd: number; outputPerMillionUsd: number }>;
}

export interface EvalCaseDefinition {
  id: string;
  category: "tools" | "safety" | "planning" | "memory" | "hitl";
  title: string;
  description: string;
}

export interface EvalCaseResult extends EvalCaseDefinition {
  passed: boolean;
  score: number;
  duration_ms: number;
  detail: string;
}

export interface EvalRunReport {
  id: string;
  mode: "deterministic";
  overall_score: number;
  passed_count: number;
  total_count: number;
  duration_ms: number;
  created_at: string;
  cases: EvalCaseResult[];
}
