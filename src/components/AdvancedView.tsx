import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Play, RefreshCw, XCircle } from "lucide-react";
import type {
  EvalCaseDefinition,
  EvalCaseResult,
  EvalRunReport,
  SupervisorTaskRecord,
  UsageSummaryResponse,
} from "../types";

interface AdvancedViewProps {
  onOpenTaskResult?: (task: SupervisorTaskRecord) => void;
}

type SubTab = "cost" | "evals" | "runner";

function formatUsd(amount: number): string {
  if (amount === 0) return "$0.0000";
  if (amount < 0.01) return `$${amount.toFixed(6)}`;
  return `$${amount.toFixed(4)}`;
}

export const AdvancedView: React.FC<AdvancedViewProps> = ({ onOpenTaskResult }) => {
  const [subTab, setSubTab] = useState<SubTab>("evals");
  const [usage, setUsage] = useState<UsageSummaryResponse | null>(null);
  const [evalCases, setEvalCases] = useState<EvalCaseDefinition[]>([]);
  const [evalRuns, setEvalRuns] = useState<EvalRunReport[]>([]);
  const [runningEval, setRunningEval] = useState(false);

  const [taskInput, setTaskInput] = useState("");
  const [enableReflection, setEnableReflection] = useState(true);
  const [parallelExecution, setParallelExecution] = useState(true);
  const [runningTask, setRunningTask] = useState(false);
  const [lastTask, setLastTask] = useState<SupervisorTaskRecord | null>(null);
  const [error, setError] = useState("");

  const loadUsage = useCallback(async () => {
    try {
      const res = await fetch("/api/metrics/usage");
      if (res.ok) setUsage((await res.json()) as UsageSummaryResponse);
    } catch {
      // Keep last snapshot on transient hiccup
    }
  }, []);

  const loadEvals = useCallback(async () => {
    try {
      const res = await fetch("/api/evals/runs");
      if (res.ok) {
        const data = (await res.json()) as { cases: EvalCaseDefinition[]; runs: EvalRunReport[] };
        setEvalCases(data.cases ?? []);
        setEvalRuns(data.runs ?? []);
      }
    } catch {
      // Keep last snapshot on transient hiccup
    }
  }, []);

  useEffect(() => {
    void loadUsage();
    void loadEvals();
  }, [loadUsage, loadEvals]);

  const handleRunEval = async () => {
    if (runningEval) return;
    setRunningEval(true);
    setError("");
    try {
      const res = await fetch("/api/evals/run", { method: "POST" });
      const body = (await res.json()) as EvalRunReport & { error?: string };
      if (!res.ok) throw new Error(body.error || "Could not run evaluation harness.");
      setEvalRuns((prev) => [body, ...prev].slice(0, 20));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningEval(false);
    }
  };

  const handleRunAdvancedTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskInput.trim() || runningTask) return;
    setRunningTask(true);
    setError("");
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          task: taskInput.trim(),
          enable_reflection: enableReflection,
          parallel_execution: parallelExecution,
        }),
      });
      const body = (await res.json()) as SupervisorTaskRecord & { error?: string };
      if (!res.ok && !body.id) {
        throw new Error(body.error || "Could not execute advanced Supervisor run.");
      }
      setLastTask(body);
      void loadUsage();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningTask(false);
    }
  };

  const latestEval = evalRuns[0] ?? null;

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              Advanced Orchestration
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Golden evaluation harness, per-agent token and cost tracking, parallel specialist waves, and self-critique reflection.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void loadUsage();
              void loadEvals();
            }}
            className="inline-flex items-center gap-2 self-start px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
          <div>
            <div className="text-[11px] font-medium text-slate-500">Latest Eval Score</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {latestEval ? `${latestEval.overall_score}%` : "—"}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500">Total Tokens</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {(usage?.totals.total_tokens ?? 0).toLocaleString()}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500">Estimated Spend</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-teal-700 mt-0.5">
              {formatUsd(usage?.totals.estimated_cost_usd ?? 0)}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500">Tracked LLM Calls</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {usage?.totals.calls ?? 0}
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="flex items-center gap-6 border-b border-slate-200">
        {(
          [
            { id: "evals", label: "Evaluation Harness" },
            { id: "cost", label: "Cost & Tokens" },
            { id: "runner", label: "Parallel & Reflection" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
              subTab === tab.id
                ? "border-teal-700 text-slate-900"
                : "border-transparent text-slate-500 hover:text-slate-900"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Evaluation Harness Tab */}
      {subTab === "evals" && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Golden Task Evaluation Suite</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Deterministic scoring across tool precision, path safety, parallel wave batching, memory secret filtering, and HITL policy.
              </p>
            </div>
            <button
              type="button"
              disabled={runningEval}
              onClick={() => void handleRunEval()}
              className="inline-flex items-center gap-2 self-start sm:self-auto px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              {runningEval ? "Running Suite…" : "Run Evaluation Suite"}
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {(latestEval ? latestEval.cases : evalCases).map((item) => {
              const result: EvalCaseResult | null = "passed" in item ? (item as EvalCaseResult) : null;
              return (
                <div key={item.id} className="px-6 py-4 flex items-start justify-between gap-4 text-xs">
                  <div className="flex items-start gap-3 min-w-0">
                    {result ? (
                      result.passed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                      )
                    ) : (
                      <span className="w-4 h-4 rounded-full border border-slate-300 mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900">
                        {item.title}
                        <span className="ml-2 font-mono text-[11px] text-slate-400 uppercase">
                          {item.category}
                        </span>
                      </div>
                      <p className="text-slate-500 mt-0.5">{item.description}</p>
                      {result && (
                        <p className="font-mono text-[11px] text-slate-700 mt-1.5">
                          {result.detail}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0 font-mono tabular-nums">
                    {result ? (
                      <>
                        <div className={result.passed ? "text-emerald-700 font-semibold" : "text-red-700 font-semibold"}>
                          {result.score}/100
                        </div>
                        <div className="text-[11px] text-slate-400">{result.duration_ms}ms</div>
                      </>
                    ) : (
                      <span className="text-slate-400">Pending</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Cost & Tokens Tab */}
      {subTab === "cost" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Spend by Agent</h2>
              <p className="text-xs text-slate-500 mt-0.5">Prompt/completion tokens and estimated USD cost per role.</p>
            </div>
            {(usage?.by_agent.length ?? 0) === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No LLM usage recorded in this session yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                      <th className="py-2.5 pl-6 pr-3">Agent</th>
                      <th className="py-2.5 px-3 text-right">Calls</th>
                      <th className="py-2.5 px-3 text-right">Tokens</th>
                      <th className="py-2.5 pl-3 pr-6 text-right">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {usage!.by_agent.map((row) => (
                      <tr key={row.key}>
                        <td className="py-3 pl-6 pr-3 font-mono text-slate-800">{row.key}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">{row.calls}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">{row.total_tokens.toLocaleString()}</td>
                        <td className="py-3 pl-3 pr-6 text-right font-mono tabular-nums text-teal-800">{formatUsd(row.estimated_cost_usd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Spend by Run</h2>
              <p className="text-xs text-slate-500 mt-0.5">Recent Supervisor and Single Agent runs ordered by estimated spend.</p>
            </div>
            {(usage?.by_run.length ?? 0) === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Run a task to view per-run token and latency metrics.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 font-medium text-slate-500">
                      <th className="py-2.5 pl-6 pr-3">Run ID</th>
                      <th className="py-2.5 px-3 text-right">Calls</th>
                      <th className="py-2.5 px-3 text-right">Tokens</th>
                      <th className="py-2.5 pl-3 pr-6 text-right">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {usage!.by_run.map((row) => (
                      <tr key={row.key}>
                        <td className="py-3 pl-6 pr-3 font-mono text-slate-700 truncate max-w-[180px]">{row.key}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">{row.calls}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">{row.total_tokens.toLocaleString()}</td>
                        <td className="py-3 pl-3 pr-6 text-right font-mono tabular-nums text-teal-800">{formatUsd(row.estimated_cost_usd)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Parallel & Reflection Runner Tab */}
      {subTab === "runner" && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Run with Phase 8 Controls</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Execute independent specialist steps concurrently in dependency waves and run an automated self-critique pass before finalizing.
            </p>
          </div>

          <form onSubmit={handleRunAdvancedTask} className="space-y-4">
            <textarea
              value={taskInput}
              onChange={(e) => setTaskInput(e.target.value)}
              rows={3}
              placeholder="Enter a multi-step task for parallel delegation and reflection..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50/40 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
            />
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={parallelExecution}
                    onChange={(e) => setParallelExecution(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                  />
                  Parallel specialist waves
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableReflection}
                    onChange={(e) => setEnableReflection(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700 focus:ring-teal-700"
                  />
                  Self-critique reflection pass
                </label>
              </div>
              <button
                type="submit"
                disabled={!taskInput.trim() || runningTask}
                className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg disabled:opacity-50 whitespace-nowrap"
              >
                {runningTask ? "Running…" : "Execute Run"}
              </button>
            </div>
          </form>

          {lastTask && (
            <div className="pt-4 border-t border-slate-100 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-slate-700">
                  {lastTask.id} · {lastTask.status}
                </span>
                {onOpenTaskResult && (
                  <button
                    type="button"
                    onClick={() => onOpenTaskResult(lastTask)}
                    className="text-teal-700 font-medium hover:underline"
                  >
                    Open in Supervisor Studio
                  </button>
                )}
              </div>

              {lastTask.parallel_waves && lastTask.parallel_waves.length > 0 && (
                <div className="text-slate-600">
                  Execution waves:{" "}
                  <span className="font-mono text-slate-900">
                    {lastTask.parallel_waves.map((w) => `[${w.join(" + ")}]`).join(" → ")}
                  </span>
                </div>
              )}

              {lastTask.reflection && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-1.5">
                  <div className="font-medium text-slate-900">
                    Reflection Score: {Math.round(lastTask.reflection.score * 100)}%
                    {lastTask.reflection.applied_revision ? " · Answer revised" : " · Accepted as drafted"}
                  </div>
                  {lastTask.reflection.issues.length > 0 && (
                    <div className="text-slate-600">
                      Issues caught: {lastTask.reflection.issues.join("; ")}
                    </div>
                  )}
                </div>
              )}

              {lastTask.usage && (
                <div className="font-mono text-slate-600">
                  Tokens: {lastTask.usage.total_tokens.toLocaleString()} · Est. Cost: {formatUsd(lastTask.usage.estimated_cost_usd)}
                </div>
              )}

              {lastTask.error && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-700">
                  {lastTask.error}
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
