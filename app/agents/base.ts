import crypto from "crypto";
import { getAgentConfig, loadConfig } from "../config.ts";
import { getLLMProvider } from "../llm/provider.ts";
import { logger } from "../logger.ts";
import { auditLog } from "../audit.ts";
import { getCurrentUsageContext, withUsageContext } from "../telemetry.ts";
import { executeTool, getToolsByNames } from "../tools/index.ts";
import type {
  AgentConfig,
  AgentRunResult,
  AgentTraceStep,
  ToolCallTrace,
} from "../types.ts";

export interface AgentRunOptions {
  task: string;
  context?: string;
  overrideTools?: string[];
  maxIterations?: number;
  onToolCall?: (trace: ToolCallTrace) => void;
  onStep?: (step: AgentTraceStep) => void;
  deferToolExecution?: boolean;
}

/**
 * Phase 1: Base Agent with iterative tool-calling loop.
 * Decides whether to invoke tools -> executes tools safely -> returns function_result -> continues until final answer.
 */
export class BaseAgent {
  public readonly config: AgentConfig;

  constructor(agentName: string) {
    this.config = getAgentConfig(agentName);
  }

  public async run(options: AgentRunOptions): Promise<AgentRunResult> {
    const started = Date.now();
    const runId = `run_${crypto.randomBytes(5).toString("hex")}`;
    const runtimeConfig = loadConfig();
    const maxIterations = Math.min(
      options.maxIterations ?? runtimeConfig.agentsConfig.defaults.max_iterations ?? 6,
      10
    );

    const allowedToolNames =
      options.overrideTools && options.overrideTools.length > 0
        ? options.overrideTools
        : this.config.tools;
    const tools = getToolsByNames(allowedToolNames);
    const provider = getLLMProvider(this.config.provider);

    const steps: AgentTraceStep[] = [];
    const toolCalls: ToolCallTrace[] = [];

    const recordStep = (step: Omit<AgentTraceStep, "id" | "timestamp">) => {
      const fullStep: AgentTraceStep = {
        ...step,
        id: `step_${crypto.randomBytes(4).toString("hex")}`,
        timestamp: new Date().toISOString(),
      };
      steps.push(fullStep);
      auditLog.record({
        run_id: runId,
        agent: this.config.name,
        action: step.type,
        event_type:
          step.type === "tool_call" || step.type === "tool_result"
            ? "tool_call"
            : step.type === "final_answer"
            ? "result"
            : step.type === "error"
            ? "error"
            : "decision",
        input_summary: step.type === "tool_call" ? JSON.stringify(step.data ?? {}) : options.task.slice(0, 180),
        output_summary: step.summary,
        detail: step.data,
        duration_ms: step.duration_ms,
        timestamp: fullStep.timestamp,
      });
      options.onStep?.(fullStep);
      return fullStep;
    };

    const fullPrompt = options.context
      ? `${options.task}\n\n--- Context from previous steps ---\n${options.context}`
      : options.task;

    logger.info("agent", `Starting agent '${this.config.name}'`, {
      runId,
      provider: this.config.provider,
      model: this.config.model,
      tools: tools.map((t) => t.name),
    });

    let previousInteractionId: string | undefined;
    let nextInput:
      | string
      | Array<{ type: "function_result"; call_id: string; name: string; result: string }> =
      fullPrompt;
    let finalAnswer = "";
    let iteration = 0;

    try {
      while (iteration < maxIterations) {
        iteration++;
        const parentCtx = getCurrentUsageContext();
        const turn = await withUsageContext(
          { runId: parentCtx?.runId ?? runId, agent: this.config.name },
          () =>
            provider.runToolTurn({
              provider: this.config.provider,
              model: this.config.model,
              systemInstruction: this.config.system_prompt,
              input: nextInput,
              previousInteractionId,
              tools,
            }),
        );

        previousInteractionId = turn.interactionId;

        for (const thought of turn.thoughts) {
          recordStep({
            type: "thought",
            iteration,
            agent: this.config.name,
            summary: thought,
          });
        }

        if (turn.functionCalls.length === 0) {
          finalAnswer = turn.text || "Agent completed without additional text output.";
          recordStep({
            type: "final_answer",
            iteration,
            agent: this.config.name,
            summary: finalAnswer.slice(0, 220),
            data: { length: finalAnswer.length },
          });
          break;
        }

        // Phase 6 LangGraph agents may only propose actions. The graph risk gate owns execution.
        if (options.deferToolExecution) {
          const action_proposals = turn.functionCalls.map((call) => ({
            action: call.name,
            args: call.arguments ?? {},
            confidence: null,
          }));
          for (const proposal of action_proposals) {
            recordStep({ type: "tool_call", iteration, agent: this.config.name,
              summary: `Proposed action '${proposal.action}' (awaiting risk gate)`, data: proposal.args });
          }
          return {
            run_id: runId, agent: this.config.name, agent_display_name: this.config.display_name,
            provider: this.config.provider, model: this.config.model, task: options.task,
            status: "completed", final_answer: "Action proposal(s) returned to the LangGraph risk gate.",
            iterations: iteration, tool_calls: [], steps, duration_ms: Date.now() - started,
            created_at: new Date(started).toISOString(), action_proposals,
          };
        }

        // Execute all requested tool calls in parallel and feed results back into the next turn
        const functionResultSteps: Array<{
          type: "function_result";
          call_id: string;
          name: string;
          result: string;
        }> = [];

        for (const call of turn.functionCalls) {
          recordStep({
            type: "tool_call",
            iteration,
            agent: this.config.name,
            summary: `Calling tool '${call.name}'`,
            data: call.arguments,
          });

          const execResult = await executeTool(call.name, call.arguments);

          const trace: ToolCallTrace = {
            id: call.id || `tc_${crypto.randomBytes(4).toString("hex")}`,
            iteration,
            tool_name: call.name,
            arguments: call.arguments,
            result: execResult.ok ? execResult.output : { error: execResult.error },
            ok: execResult.ok,
            error: execResult.error,
            duration_ms: execResult.duration_ms,
            timestamp: new Date().toISOString(),
          };
          toolCalls.push(trace);
          options.onToolCall?.(trace);

          recordStep({
            type: "tool_result",
            iteration,
            agent: this.config.name,
            summary: execResult.ok
              ? `Tool '${call.name}' succeeded (${execResult.duration_ms}ms)`
              : `Tool '${call.name}' failed: ${execResult.error}`,
            data: trace.result,
            duration_ms: execResult.duration_ms,
          });

          logger.info("tool", `Executed tool '${call.name}' for agent '${this.config.name}'`, {
            runId,
            iteration,
            ok: execResult.ok,
            durationMs: execResult.duration_ms,
          });

          functionResultSteps.push({
            type: "function_result",
            call_id: call.id,
            name: call.name,
            result: JSON.stringify(trace.result),
          });
        }

        nextInput = functionResultSteps;
      }

      if (!finalAnswer) {
        finalAnswer =
          "Reached maximum tool-calling iterations before producing a final text summary. Inspect the tool results above for details.";
      }

      const durationMs = Date.now() - started;
      logger.info("agent", `Completed agent '${this.config.name}'`, {
        runId,
        iterations: iteration,
        toolCalls: toolCalls.length,
        durationMs,
      });

      return {
        run_id: runId,
        agent: this.config.name,
        agent_display_name: this.config.display_name,
        provider: this.config.provider,
        model: this.config.model,
        task: options.task,
        status: "completed",
        final_answer: finalAnswer,
        iterations: iteration,
        tool_calls: toolCalls,
        steps,
        duration_ms: durationMs,
        created_at: new Date(started).toISOString(),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error("agent", `Agent '${this.config.name}' failed`, {
        runId,
        error: message,
      });
      recordStep({
        type: "error",
        iteration: Math.max(iteration, 1),
        agent: this.config.name,
        summary: message,
      });

      return {
        run_id: runId,
        agent: this.config.name,
        agent_display_name: this.config.display_name,
        provider: this.config.provider,
        model: this.config.model,
        task: options.task,
        status: "failed",
        final_answer: "",
        iterations: Math.max(iteration, 1),
        tool_calls: toolCalls,
        steps,
        duration_ms: Date.now() - started,
        created_at: new Date(started).toISOString(),
        error: message,
      };
    }
  }
}
