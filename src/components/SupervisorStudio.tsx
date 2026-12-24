import React, { useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Play,
  RotateCcw,
} from "lucide-react";
import type {
  SpecialistExecutionRecord,
  SpecialistName,
  SupervisorTaskRecord,
} from "../types";
import { MarkdownOutput } from "./MarkdownOutput";

interface SupervisorStudioProps {
  activeTask: SupervisorTaskRecord | null;
  onTaskUpdated: (task: SupervisorTaskRecord) => void;
  onRefreshHistory: () => void;
}

const PRESET_TASKS = [
  {
    label: "Audit YAML & Token Budget",
    prompt:
      "Inspect config/agents.yaml and config/tools.yaml in this repository, calculate the monthly LLM spend if we run 12,500 daily multi-agent tasks at $0.00045 per task over 30 days plus $42.50 in hosting overhead, and review our Phase 0-2 setup for readiness before Phase 3.",
  },
  {
    label: "Design Phase 3 Shared State",
    prompt:
      "Research best practices for LangGraph shared graph state schemas, write a clean TypeScript State interface and reducer blueprint tailored for Trellis's Researcher, Coder, and Reviewer nodes, and review the proposed schema for edge cases and type safety.",
  },
  {
    label: "Security Audit of Built-in Tools",
    prompt:
      "Inspect app/tools/calculator.ts and app/tools/file_reader.ts, analyze their security boundaries and test cases, and produce a concise verification report confirming safe math evaluation and path confinement.",
  },
];

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function statusTone(status: string): string {
  switch (status) {
    case "completed":
      return "text-emerald-700";
    case "failed":
      return "text-red-700";
    case "running":
    case "planning":
    case "delegated":
    case "synthesizing":
      return "text-amber-700";
    default:
      return "text-slate-500";
  }
}

function formatStatusLabel(status: string): string {
  switch (status) {
    case "planning":
      return "Planning";
    case "delegated":
      return "Delegated";
    case "synthesizing":
      return "Synthesizing";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "running":
      return "Running";
    default:
      return "Pending";
  }
}

function specialistLabel(name: SpecialistName): string {
  if (name === "researcher") return "Researcher";
  if (name === "coder") return "Coder";
  return "Reviewer";
}

export const SupervisorStudio: React.FC<SupervisorStudioProps> = ({
  activeTask,
  onTaskUpdated,
  onRefreshHistory,
}) => {
  const [taskInput, setTaskInput] = useState(PRESET_TASKS[0].prompt);
  const [isRunning, setIsRunning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});

  const toggleStep = (stepId: string) => {
    setExpandedSteps((prev) => ({ ...prev, [stepId]: !prev[stepId] }));
  };

  const toggleTool = (toolId: string) => {
    setExpandedToolIds((prev) => ({ ...prev, [toolId]: !prev[toolId] }));
  };

  const handleRunOrchestration = async (promptOverride?: string) => {
    const prompt = (promptOverride ?? taskInput).trim();
    if (!prompt || isRunning) return;

    setIsRunning(true);
    setErrorMessage(null);
    setExpandedSteps({});
    setExpandedToolIds({});

    try {
      const response = await fetch("/api/tasks/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: prompt }),
      });

      if (!response.ok || !response.body) {
        const errBody = await response.json().catch(() => ({ error: "Request failed." }));
        throw new Error(errBody.error || `HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";

        for (const frame of frames) {
          const lines = frame.split("\n");
          let eventType = "message";
          let dataLine = "";
          for (const line of lines) {
            if (line.startsWith("event:")) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLine += line.slice(5).trim();
            }
          }
          if (!dataLine) continue;

          try {
            const parsed = JSON.parse(dataLine);
            if (eventType === "snapshot" || eventType === "done") {
              const snapshot = parsed as SupervisorTaskRecord;
              onTaskUpdated(snapshot);
              if (eventType === "done") {
                onRefreshHistory();
                if (snapshot.status === "failed" && snapshot.error) {
                  setErrorMessage(snapshot.error);
                }
              }
            } else if (eventType === "error") {
              setErrorMessage(parsed.error || "Orchestration stream error.");
            }
          } catch {
            // Ignore malformed chunk
          }
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRunning(false);
    }
  };

  const activeSpecialists = new Set(
    (activeTask?.plan ?? []).map((step) => step.assigned_agent)
  );

  const stageState = (stage: "plan" | "researcher" | "coder" | "reviewer" | "synthesis") => {
    if (!activeTask) return "idle";
    if (stage === "plan") {
      if (activeTask.status === "planning") return "active";
      if (activeTask.plan.length > 0) return "done";
      return "idle";
    }
    if (stage === "synthesis") {
      if (activeTask.status === "synthesizing") return "active";
      if (activeTask.status === "completed") return "done";
      return "idle";
    }
    const assignedSteps = activeTask.plan.filter((s) => s.assigned_agent === stage);
    if (assignedSteps.length === 0) return "unused";
    if (assignedSteps.some((s) => s.status === "running")) return "active";
    if (assignedSteps.some((s) => s.status === "failed")) return "failed";
    if (assignedSteps.every((s) => s.status === "completed")) return "done";
    return "pending";
  };

  const stageStyle = (state: string) => {
    if (state === "active") return "border-teal-700 bg-teal-50/70 text-teal-900";
    if (state === "done") return "border-slate-300 bg-white text-slate-900";
    if (state === "failed") return "border-red-300 bg-red-50/60 text-red-900";
    if (state === "unused") return "border-slate-200 bg-slate-50/60 text-slate-400";
    return "border-slate-200 bg-white text-slate-600";
  };

  const stageLabelText = (state: string) => {
    if (state === "active") return "Active";
    if (state === "done") return "Done";
    if (state === "failed") return "Failed";
    if (state === "unused") return "Not routed";
    if (state === "pending") return "Queued";
    return "Idle";
  };

  const getSpecialistResult = (stepId: string): SpecialistExecutionRecord | undefined =>
    activeTask?.specialist_results.find((r) => r.step_id === stepId);

  return (
    <div className="space-y-6">
      {/* Task Submission Panel */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 mb-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              Supervisor Delegation Studio
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Phase 2 orchestrator decomposes multi-step tasks, routes sub-tasks to Researcher, Coder, and Reviewer specialists, and synthesizes verified answers.
            </p>
          </div>
          {activeTask && (
            <div className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0">
              {activeTask.id} · {formatDuration(activeTask.duration_ms)}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <textarea
            value={taskInput}
            onChange={(e) => setTaskInput(e.target.value)}
            rows={3}
            disabled={isRunning}
            placeholder="Describe a multi-step task that requires research, calculation or coding, and review..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15 transition-colors resize-y"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500 mr-1">Sample tasks:</span>
              {PRESET_TASKS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setTaskInput(preset.prompt)}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {activeTask && !isRunning && (
                <button
                  type="button"
                  onClick={() => handleRunOrchestration()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Re-run
                </button>
              )}
              <button
                type="button"
                disabled={isRunning || !taskInput.trim()}
                onClick={() => handleRunOrchestration()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 focus-visible:ring-offset-2"
              >
                <Play className="w-3.5 h-3.5" />
                {isRunning ? "Orchestrating..." : "Run Orchestration"}
              </button>
            </div>
          </div>
        </div>

        {errorMessage && (
          <div className="mt-4 px-3.5 py-2.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800">
            <span className="font-semibold">Execution Error:</span> {errorMessage}
          </div>
        )}
      </section>

      {/* Delegation Architecture Pipeline */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between gap-4 mb-4">
          <h2 className="text-sm font-semibold text-slate-900">Delegation Flow</h2>
          <div className="text-xs text-slate-500">
            {activeTask ? (
              <span>
                State:{" "}
                <span className={`font-medium ${statusTone(activeTask.status)}`}>
                  {formatStatusLabel(activeTask.status)}
                </span>
                <span className="mx-1.5 text-slate-300">·</span>
                <span>Current agent: {activeTask.current_agent}</span>
                <span className="mx-1.5 text-slate-300">·</span>
                <span className="font-mono tabular-nums">
                  {activeTask.tool_calls_count} tool call{activeTask.tool_calls_count === 1 ? "" : "s"}
                </span>
              </span>
            ) : (
              "Ready to decompose and route a multi-step task"
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-11 gap-3 items-center">
          {/* Supervisor Plan Node */}
          <div className={`lg:col-span-3 rounded-lg border px-4 py-3 transition-colors ${stageStyle(stageState("plan"))}`}>
            <div className="text-xs text-slate-500">Stage 1 · Planner</div>
            <div className="text-sm font-semibold mt-0.5">Supervisor</div>
            <div className="text-xs mt-1 font-medium">
              {stageLabelText(stageState("plan"))}
            </div>
          </div>

          <div className="hidden lg:flex justify-center text-slate-300">
            <ArrowRight className="w-4 h-4" />
          </div>

          {/* Specialists Cluster */}
          <div className="lg:col-span-4 grid grid-cols-3 gap-2">
            {(["researcher", "coder", "reviewer"] as SpecialistName[]).map((spec) => {
              const st = stageState(spec);
              const routedCount = activeTask?.plan.filter((s) => s.assigned_agent === spec).length ?? 0;
              return (
                <div
                  key={spec}
                  className={`rounded-lg border px-3 py-3 transition-colors ${stageStyle(st)}`}
                >
                  <div className="text-[11px] text-slate-500 truncate">Specialist</div>
                  <div className="text-xs font-semibold mt-0.5 truncate">
                    {specialistLabel(spec)}
                  </div>
                  <div className="text-[11px] mt-1 font-medium tabular-nums truncate">
                    {routedCount > 0 ? `${stageLabelText(st)} (${routedCount})` : stageLabelText(st)}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="hidden lg:flex justify-center text-slate-300">
            <ArrowRight className="w-4 h-4" />
          </div>

          {/* Synthesis Node */}
          <div className={`lg:col-span-2 rounded-lg border px-4 py-3 transition-colors ${stageStyle(stageState("synthesis"))}`}>
            <div className="text-xs text-slate-500">Stage 3 · Output</div>
            <div className="text-sm font-semibold mt-0.5">Synthesis</div>
            <div className="text-xs mt-1 font-medium">
              {stageLabelText(stageState("synthesis"))}
            </div>
          </div>
        </div>
      </section>

      {/* Main Split: Plan & Specialist Reports + Final Answer */}
      {!activeTask ? (
        <section className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <h3 className="text-base font-semibold text-slate-900">
            No active orchestration run yet
          </h3>
          <p className="text-sm text-slate-600 mt-1.5 max-w-lg mx-auto">
            Select one of the sample multi-step tasks above or enter your own prompt to inspect live task decomposition, specialist delegation, tool execution, and final synthesis.
          </p>
          <button
            type="button"
            onClick={() => handleRunOrchestration(PRESET_TASKS[0].prompt)}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
          >
            <Play className="w-3.5 h-3.5" />
            Run First Multi-Step Task
          </button>
        </section>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left 7 columns: Observable Plan & Specialist Execution Details */}
          <div className="xl:col-span-7 space-y-6">
            {/* Observable Plan Table */}
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">
                  Supervisor Execution Plan
                </h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  {activeTask.plan_summary || "Generating structured sub-task plan..."}
                </p>
              </div>

              {activeTask.plan.length === 0 ? (
                <div className="p-6 space-y-2.5">
                  <div className="h-9 bg-slate-100 rounded animate-pulse" />
                  <div className="h-9 bg-slate-100 rounded animate-pulse" />
                  <div className="h-9 bg-slate-100 rounded animate-pulse" />
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-[12px] font-medium text-slate-500">
                        <th className="py-2.5 pl-6 pr-3">Step</th>
                        <th className="py-2.5 px-3">Sub-task & Rationale</th>
                        <th className="py-2.5 px-3">Specialist</th>
                        <th className="py-2.5 pl-3 pr-6 text-right">State</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {activeTask.plan.map((step) => {
                        const resultRec = getSpecialistResult(step.step_id);
                        const isOpen = Boolean(expandedSteps[step.step_id]);

                        return (
                          <React.Fragment key={step.step_id}>
                            <tr
                              onClick={() => resultRec && toggleStep(step.step_id)}
                              className={`transition-colors ${
                                resultRec ? "cursor-pointer hover:bg-slate-50/80" : ""
                              }`}
                            >
                              <td className="py-3 pl-6 pr-3 align-top font-mono text-xs text-slate-500 whitespace-nowrap">
                                <span className="inline-flex items-center gap-1">
                                  {resultRec ? (
                                    isOpen ? (
                                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                                    )
                                  ) : (
                                    <span className="w-3.5 inline-block" />
                                  )}
                                  {step.step_id}
                                </span>
                              </td>
                              <td className="py-3 px-3 align-top">
                                <div className="font-medium text-slate-900">{step.title}</div>
                                <div className="text-xs text-slate-500 mt-0.5">
                                  {step.rationale}
                                </div>
                                {step.depends_on.length > 0 && (
                                  <div className="text-[11px] font-mono text-slate-400 mt-1">
                                    Depends on: {step.depends_on.join(", ")}
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-3 align-top text-xs font-medium text-slate-700 whitespace-nowrap">
                                {specialistLabel(step.assigned_agent)}
                                {resultRec && resultRec.tool_calls.length > 0 && (
                                  <div className="text-[11px] text-slate-500 font-normal mt-0.5 tabular-nums">
                                    {resultRec.tool_calls.length} tool call
                                    {resultRec.tool_calls.length === 1 ? "" : "s"}
                                  </div>
                                )}
                              </td>
                              <td className="py-3 pl-3 pr-6 align-top text-right whitespace-nowrap">
                                <div className={`text-xs font-medium ${statusTone(step.status)}`}>
                                  {formatStatusLabel(step.status)}
                                </div>
                                {resultRec && (
                                  <div className="text-[11px] font-mono text-slate-400 tabular-nums mt-0.5">
                                    {formatDuration(resultRec.duration_ms)}
                                  </div>
                                )}
                              </td>
                            </tr>

                            {isOpen && resultRec && (
                              <tr className="bg-slate-50/70">
                                <td colSpan={4} className="px-6 py-4">
                                  <div className="space-y-4">
                                    <div>
                                      <div className="text-xs font-semibold text-slate-700 mb-1">
                                        Delegated Instruction
                                      </div>
                                      <p className="text-xs text-slate-600 leading-relaxed">
                                        {resultRec.subtask}
                                      </p>
                                    </div>

                                    {resultRec.tool_calls.length > 0 && (
                                      <div>
                                        <div className="text-xs font-semibold text-slate-700 mb-2">
                                          Tool Calls Executed ({resultRec.tool_calls.length})
                                        </div>
                                        <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg bg-white">
                                          {resultRec.tool_calls.map((tc) => {
                                            const tcOpen = Boolean(expandedToolIds[tc.id]);
                                            return (
                                              <div key={tc.id} className="px-3.5 py-2.5">
                                                <button
                                                  type="button"
                                                  onClick={() => toggleTool(tc.id)}
                                                  className="w-full flex items-center justify-between gap-3 text-left text-xs"
                                                >
                                                  <span className="inline-flex items-center gap-1.5 font-mono font-medium text-slate-800">
                                                    {tcOpen ? (
                                                      <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                                                    ) : (
                                                      <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                                                    )}
                                                    {tc.tool_name}
                                                  </span>
                                                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                                                    {tc.ok ? "OK" : "Error"} · {tc.duration_ms}ms
                                                  </span>
                                                </button>

                                                {tcOpen && (
                                                  <div className="mt-2.5 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                                                    <div>
                                                      <div className="text-[11px] text-slate-500 mb-1">
                                                        Arguments
                                                      </div>
                                                      <pre className="p-2.5 rounded bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-48">
                                                        {JSON.stringify(tc.arguments, null, 2)}
                                                      </pre>
                                                    </div>
                                                    <div>
                                                      <div className="text-[11px] text-slate-500 mb-1">
                                                        Tool Output
                                                      </div>
                                                      <pre className="p-2.5 rounded bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-48">
                                                        {JSON.stringify(tc.result, null, 2)}
                                                      </pre>
                                                    </div>
                                                  </div>
                                                )}
                                              </div>
                                            );
                                          })}
                                        </div>
                                      </div>
                                    )}

                                    <div>
                                      <div className="text-xs font-semibold text-slate-700 mb-1">
                                        Report Returned to Supervisor
                                      </div>
                                      <div className="pt-1">
                                        <MarkdownOutput content={resultRec.output} compact />
                                      </div>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Execution Event Timeline */}
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Run Timeline</h2>
                <span className="text-xs font-mono text-slate-500 tabular-nums">
                  {activeTask.events.length} events
                </span>
              </div>
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {activeTask.events.map((ev) => (
                  <div
                    key={ev.id}
                    className="px-6 py-2.5 flex items-baseline justify-between gap-4 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-slate-800">{ev.agent}</span>
                      <span className="mx-1.5 text-slate-300">/</span>
                      <span className="text-slate-600">{ev.summary}</span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                      {new Date(ev.timestamp).toLocaleTimeString([], {
                        hour12: false,
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Right 5 columns: Supervisor Synthesized Deliverable */}
          <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-baseline justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Final Synthesized Answer
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Compiled by Supervisor from {activeSpecialists.size} routed specialist
                  {activeSpecialists.size === 1 ? "" : "s"}
                </p>
              </div>
              <span className={`text-xs font-medium whitespace-nowrap ${statusTone(activeTask.status)}`}>
                {formatStatusLabel(activeTask.status)}
              </span>
            </div>

            <div className="p-6">
              {activeTask.result ? (
                <MarkdownOutput content={activeTask.result} />
              ) : activeTask.status === "failed" ? (
                <div className="text-sm text-red-700">
                  {activeTask.error || "Orchestration failed before synthesis."}
                </div>
              ) : (
                <div className="space-y-3 py-4">
                  <div className="text-xs text-slate-500">
                    Waiting for specialists to finish and return results to the Supervisor...
                  </div>
                  <div className="h-3.5 bg-slate-100 rounded w-5/6 animate-pulse" />
                  <div className="h-3.5 bg-slate-100 rounded w-full animate-pulse" />
                  <div className="h-3.5 bg-slate-100 rounded w-4/6 animate-pulse" />
                  <div className="h-3.5 bg-slate-100 rounded w-3/4 animate-pulse" />
                </div>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
