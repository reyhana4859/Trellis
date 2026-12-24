import type { AgentRunResult, SupervisorTaskRecord } from "./types.ts";

const MAX_TASKS = 50;

class InMemoryTaskStore {
  private tasks = new Map<string, SupervisorTaskRecord>();
  private orderedIds: string[] = [];

  public saveTask(record: SupervisorTaskRecord): void {
    if (!this.tasks.has(record.id)) {
      this.orderedIds.unshift(record.id);
      if (this.orderedIds.length > MAX_TASKS) {
        const oldest = this.orderedIds.pop();
        if (oldest) this.tasks.delete(oldest);
      }
    }
    this.tasks.set(record.id, structuredClone(record));
  }

  public saveSingleAgentRun(run: AgentRunResult): SupervisorTaskRecord {
    const record: SupervisorTaskRecord = {
      id: run.run_id,
      mode: "single_agent",
      user_input: run.task,
      status: run.status === "completed" ? "completed" : "failed",
      current_agent: run.agent,
      plan_summary: `Direct Phase 1 execution by ${run.agent_display_name} (${run.tool_calls.length} tool call${run.tool_calls.length === 1 ? "" : "s"})`,
      plan: [
        {
          step_id: "step_1",
          title: `Execute with ${run.agent_display_name}`,
          subtask: run.task,
          assigned_agent: (
            run.agent === "researcher" || run.agent === "coder" || run.agent === "reviewer"
              ? run.agent
              : "coder"
          ),
          rationale: "Single-agent tool-calling loop (Phase 1)",
          depends_on: [],
          status: run.status === "completed" ? "completed" : "failed",
        },
      ],
      specialist_results: [
        {
          step_id: "step_1",
          title: `Execute with ${run.agent_display_name}`,
          assigned_agent: (
            run.agent === "researcher" || run.agent === "coder" || run.agent === "reviewer"
              ? run.agent
              : "coder"
          ),
          agent_display_name: run.agent_display_name,
          subtask: run.task,
          rationale: "Single-agent execution",
          status: run.status,
          output: run.final_answer,
          tool_calls: run.tool_calls,
          iterations: run.iterations,
          duration_ms: run.duration_ms,
          started_at: run.created_at,
          completed_at: new Date().toISOString(),
          error: run.error,
        },
      ],
      tool_calls_count: run.tool_calls.length,
      result: run.final_answer,
      events: run.steps.map((s) => ({
        id: s.id,
        run_id: run.run_id,
        timestamp: s.timestamp,
        phase:
          s.type === "tool_call" || s.type === "tool_result"
            ? "tool_call"
            : s.type === "error"
            ? "error"
            : "completed",
        agent: s.agent,
        action: s.type,
        summary: s.summary,
        detail: s.data,
      })),
      duration_ms: run.duration_ms,
      created_at: run.created_at,
      completed_at: new Date().toISOString(),
      error: run.error,
    };

    this.saveTask(record);
    return record;
  }

  public getTask(id: string): SupervisorTaskRecord | undefined {
    const found = this.tasks.get(id);
    return found ? structuredClone(found) : undefined;
  }

  public listTasks(): SupervisorTaskRecord[] {
    return this.orderedIds
      .map((id) => this.tasks.get(id))
      .filter((t): t is SupervisorTaskRecord => Boolean(t))
      .map((t) => structuredClone(t));
  }
}

export const taskStore = new InMemoryTaskStore();
