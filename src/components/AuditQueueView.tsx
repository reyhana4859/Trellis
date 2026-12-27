import React, { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Download,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
} from "lucide-react";
import type {
  AuditEventRecord,
  AuditEventType,
  AuditRunSummary,
  MemoryFactRecord,
  QueueJobMode,
  QueueJobRecord,
  QueueStats,
} from "../types";

interface AuditQueueViewProps {
  onOpenHumanReview: () => void;
}

type SubTab = "queue" | "audit" | "memory";

const EVENT_TYPE_OPTIONS: Array<{ value: "" | AuditEventType; label: string }> = [
  { value: "", label: "All types" },
  { value: "queue", label: "Queue" },
  { value: "plan", label: "Plan" },
  { value: "delegation", label: "Delegation" },
  { value: "tool_call", label: "Tool Call" },
  { value: "memory", label: "Memory" },
  { value: "decision", label: "Decision" },
  { value: "escalation", label: "Escalation" },
  { value: "result", label: "Result" },
  { value: "error", label: "Error" },
];

const STATUS_META: Record<QueueJobRecord["status"], { label: string; className: string }> = {
  queued: { label: "Queued", className: "text-slate-600" },
  running: { label: "Running", className: "text-teal-700" },
  pending_review: { label: "Waiting for Human", className: "text-amber-700" },
  completed: { label: "Completed", className: "text-emerald-700" },
  failed: { label: "Failed", className: "text-red-700" },
};

function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

export const AuditQueueView: React.FC<AuditQueueViewProps> = ({ onOpenHumanReview }) => {
  const [subTab, setSubTab] = useState<SubTab>("queue");
  const [taskInput, setTaskInput] = useState("");
  const [mode, setMode] = useState<QueueJobMode>("guarded_graph");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const [jobs, setJobs] = useState<QueueJobRecord[]>([]);
  const [stats, setStats] = useState<QueueStats | null>(null);
  const [events, setEvents] = useState<AuditEventRecord[]>([]);
  const [runs, setRuns] = useState<AuditRunSummary[]>([]);
  const [memoryFacts, setMemoryFacts] = useState<MemoryFactRecord[]>([]);
  const [memoryBackend, setMemoryBackend] = useState<string>("in-memory");

  const [runFilter, setRunFilter] = useState("");
  const [agentFilter, setAgentFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState<"" | AuditEventType>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedEventId, setExpandedEventId] = useState<string | null>(null);
  const [selectedJob, setSelectedJob] = useState<QueueJobRecord | null>(null);

  const loadJobs = useCallback(async () => {
    try {
      const res = await fetch("/api/queue/jobs");
      if (!res.ok) return;
      const body = (await res.json()) as { jobs: QueueJobRecord[]; stats: QueueStats };
      setJobs(body.jobs ?? []);
      setStats(body.stats ?? null);
      setSelectedJob((current) => {
        if (!current) return null;
        return body.jobs.find((j) => j.id === current.id) ?? current;
      });
    } catch {
      // Keep last known snapshot on transient hiccup
    }
  }, []);

  const loadAudit = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (runFilter.trim()) params.set("run_id", runFilter.trim());
      if (agentFilter.trim()) params.set("agent", agentFilter.trim());
      if (typeFilter) params.set("event_type", typeFilter);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());
      params.set("limit", "150");
      const res = await fetch(`/api/audit?${params.toString()}`);
      if (!res.ok) return;
      const body = (await res.json()) as { events: AuditEventRecord[]; runs: AuditRunSummary[] };
      setEvents(body.events ?? []);
      setRuns(body.runs ?? []);
    } catch {
      // Ignore transient hiccup
    }
  }, [runFilter, agentFilter, typeFilter, searchQuery]);

  const loadMemory = useCallback(async () => {
    try {
      const res = await fetch("/api/memory?limit=100");
      if (!res.ok) return;
      const body = (await res.json()) as { backend: string; facts: MemoryFactRecord[] };
      setMemoryBackend(body.backend || "in-memory");
      setMemoryFacts(body.facts ?? []);
    } catch {
      // Ignore transient hiccup
    }
  }, []);

  const refreshAll = useCallback(() => {
    void loadJobs();
    void loadAudit();
    void loadMemory();
  }, [loadJobs, loadAudit, loadMemory]);

  useEffect(() => {
    refreshAll();
    const timer = window.setInterval(() => {
      void loadJobs();
      void loadAudit();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [refreshAll, loadJobs, loadAudit]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskInput.trim() || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/queue/jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: taskInput.trim(), mode }),
      });
      const body = (await res.json()) as { job?: QueueJobRecord; error?: string };
      if (!res.ok || !body.job) {
        throw new Error(body.error || "Could not enqueue background task.");
      }
      setTaskInput("");
      setSelectedJob(body.job);
      setSubTab("queue");
      await Promise.all([loadJobs(), loadAudit()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const inspectRunAudit = (runId: string) => {
    setRunFilter(runId);
    setSubTab("audit");
  };

  const pendingReviewCount = stats?.pending_review ?? jobs.filter((j) => j.status === "pending_review").length;
  const knownAgents = Array.from(new Set(runs.flatMap((r) => r.agents))).sort();

  return (
    <div className="space-y-6">
      {/* Header + Submit Form */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              Task Queue & Audit Trail
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Submit background runs, handle escalations, and inspect every agent decision, tool call, and memory event.
            </p>
          </div>
          <button
            type="button"
            onClick={refreshAll}
            className="inline-flex items-center gap-2 self-start px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <textarea
            value={taskInput}
            onChange={(e) => setTaskInput(e.target.value)}
            rows={2}
            placeholder="Describe a task to run in the background queue..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50/40 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
          />
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
              <button
                type="button"
                onClick={() => setMode("guarded_graph")}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === "guarded_graph"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Guarded Graph (Memory + HITL)
              </button>
              <button
                type="button"
                onClick={() => setMode("supervisor")}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === "supervisor"
                    ? "bg-white text-slate-900 shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Supervisor Pipeline
              </button>
            </div>

            <button
              type="submit"
              disabled={!taskInput.trim() || submitting}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              {submitting ? "Queueing…" : "Queue Task"}
            </button>
          </div>
        </form>

        {error && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {/* Quiet inline summary metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
          <div>
            <div className="text-[11px] font-medium text-slate-500">Active / Queued</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {(stats?.running ?? 0) + (stats?.queued ?? 0)}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500">Waiting for Review</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-amber-700 mt-0.5">
              {pendingReviewCount}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500">Completed Jobs</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-emerald-700 mt-0.5">
              {stats?.completed ?? 0}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-slate-500">Audit Events</div>
            <div className="text-lg font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
              {events.length}
            </div>
          </div>
        </div>
      </section>

      {pendingReviewCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-5 py-3.5">
          <div className="flex items-center gap-2.5 text-sm text-amber-900">
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              {pendingReviewCount} queued {pendingReviewCount === 1 ? "task is" : "tasks are"} paused waiting for human approval.
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenHumanReview}
            className="self-start sm:self-auto px-3 py-1.5 text-xs font-medium text-amber-900 bg-white border border-amber-300 rounded-lg hover:bg-amber-100/60 transition-colors whitespace-nowrap"
          >
            Open Human Review
          </button>
        </div>
      )}

      {/* Sub-navigation tabs */}
      <div className="flex items-center justify-between gap-4 border-b border-slate-200">
        <div className="flex items-center gap-6">
          {(
            [
              { id: "queue", label: "Background Queue" },
              { id: "audit", label: "Audit Trail" },
              { id: "memory", label: "Memory Explorer" },
            ] as const
          ).map((tab) => {
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`pb-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap ${
                  active
                    ? "border-teal-700 text-slate-900"
                    : "border-transparent text-slate-500 hover:text-slate-900"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        {subTab === "audit" && runFilter.trim() && (
          <a
            href={`/api/audit/runs/${encodeURIComponent(runFilter.trim())}/export`}
            className="inline-flex items-center gap-1.5 pb-2.5 text-xs font-medium text-teal-700 hover:text-teal-900 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </a>
        )}
      </div>

      {/* Queue Tab */}
      {subTab === "queue" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <section className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            {jobs.length === 0 ? (
              <div className="p-10 text-center">
                <h2 className="text-sm font-semibold text-slate-900">No background jobs yet</h2>
                <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                  Submit a task above to run it asynchronously through the guarded LangGraph pipeline or Supervisor orchestrator.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                      <th className="py-2.5 pl-5 pr-3">Job</th>
                      <th className="py-2.5 px-3">Task</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Duration</th>
                      <th className="py-2.5 pl-3 pr-5 text-right">Audit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {jobs.map((job) => {
                      const statusMeta = STATUS_META[job.status];
                      const selected = selectedJob?.id === job.id;
                      return (
                        <tr
                          key={job.id}
                          onClick={() => setSelectedJob(job)}
                          className={`cursor-pointer transition-colors ${
                            selected ? "bg-teal-50/50" : "hover:bg-slate-50"
                          }`}
                        >
                          <td className="py-3 pl-5 pr-3 whitespace-nowrap">
                            <div className="font-mono text-slate-700">{job.id}</div>
                            <div className="text-[11px] text-slate-400">
                              {job.mode === "guarded_graph" ? "Guarded" : "Supervisor"}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-slate-900 max-w-xs truncate">
                            {job.task}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span className={`font-medium ${statusMeta.className}`}>
                              {statusMeta.label}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {formatDuration(job.duration_ms)}
                          </td>
                          <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                inspectRunAudit(job.run_id || job.id);
                              }}
                              className="text-teal-700 font-medium hover:text-teal-900"
                            >
                              Trail
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <aside className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900">Selected Job</h2>
            {!selectedJob ? (
              <p className="text-xs text-slate-500">
                Select any job in the queue to inspect its status, final answer, or error details.
              </p>
            ) : (
              <div className="space-y-3 text-xs">
                <div>
                  <div className="text-slate-500">Job ID</div>
                  <div className="font-mono text-slate-900 mt-0.5 break-all">{selectedJob.id}</div>
                </div>
                <div>
                  <div className="text-slate-500">Thread ID</div>
                  <div className="font-mono text-slate-700 mt-0.5 break-all">{selectedJob.thread_id}</div>
                </div>
                <div>
                  <div className="text-slate-500">Status</div>
                  <div className={`font-medium mt-0.5 ${STATUS_META[selectedJob.status].className}`}>
                    {STATUS_META[selectedJob.status].label} · {selectedJob.current_agent}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Task</div>
                  <p className="text-slate-800 mt-0.5 whitespace-pre-wrap">{selectedJob.task}</p>
                </div>
                {selectedJob.final_result && (
                  <div>
                    <div className="text-slate-500">Final Result</div>
                    <div className="mt-1 rounded-lg bg-slate-50 border border-slate-200 p-3 text-slate-800 whitespace-pre-wrap max-h-52 overflow-auto">
                      {selectedJob.final_result}
                    </div>
                  </div>
                )}
                {selectedJob.error && (
                  <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-red-700">
                    {selectedJob.error}
                  </div>
                )}
                <div className="flex flex-wrap gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => inspectRunAudit(selectedJob.run_id || selectedJob.id)}
                    className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 rounded-lg hover:bg-teal-100 transition-colors"
                  >
                    View Audit Trail
                  </button>
                  {selectedJob.status === "pending_review" && (
                    <button
                      type="button"
                      onClick={onOpenHumanReview}
                      className="px-3 py-1.5 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 transition-colors"
                    >
                      Approve / Reject
                    </button>
                  )}
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Audit Trail Tab */}
      {subTab === "audit" && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search actions, inputs, outputs…"
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 focus:border-teal-700 focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={runFilter}
                onChange={(e) => setRunFilter(e.target.value)}
                placeholder="Run ID filter"
                className="px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 focus:border-teal-700 focus:outline-none w-44"
              />
              <select
                value={agentFilter}
                onChange={(e) => setAgentFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white focus:border-teal-700 focus:outline-none"
              >
                <option value="">All agents</option>
                {knownAgents.map((agent) => (
                  <option key={agent} value={agent}>
                    {agent}
                  </option>
                ))}
              </select>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value as "" | AuditEventType)}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white focus:border-teal-700 focus:outline-none"
              >
                {EVENT_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value || "all"} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {(runFilter || agentFilter || typeFilter || searchQuery) && (
                <button
                  type="button"
                  onClick={() => {
                    setRunFilter("");
                    setAgentFilter("");
                    setTypeFilter("");
                    setSearchQuery("");
                  }}
                  className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-slate-900"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {events.length === 0 ? (
            <div className="p-10 text-center">
              <h2 className="text-sm font-semibold text-slate-900">No audit events recorded</h2>
              <p className="text-xs text-slate-500 mt-1">
                Every agent plan, delegation, tool call, memory read/write, and human decision will appear here automatically.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {events.map((ev) => {
                const expanded = expandedEventId === ev.id;
                return (
                  <div key={ev.id} className="text-xs">
                    <button
                      type="button"
                      onClick={() => setExpandedEventId(expanded ? null : ev.id)}
                      className="w-full px-5 py-3 flex items-start gap-3 text-left hover:bg-slate-50 transition-colors"
                    >
                      <span className="mt-0.5 text-slate-400 shrink-0">
                        {expanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <span className="font-mono tabular-nums text-slate-400 w-20 shrink-0">
                        {formatTime(ev.timestamp)}
                      </span>
                      <span className="font-mono text-slate-700 w-28 truncate shrink-0">
                        {ev.agent}
                      </span>
                      <span
                        className={`font-medium w-24 shrink-0 ${
                          ev.event_type === "error"
                            ? "text-red-700"
                            : ev.event_type === "escalation"
                            ? "text-amber-700"
                            : ev.event_type === "memory"
                            ? "text-teal-700"
                            : "text-slate-500"
                        }`}
                      >
                        {ev.event_type}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="font-medium text-slate-900 truncate">{ev.action}</div>
                        <div className="text-slate-500 truncate mt-0.5">
                          {ev.output_summary || ev.input_summary || "—"}
                        </div>
                      </div>
                      <span className="font-mono tabular-nums text-slate-400 shrink-0">
                        {formatDuration(ev.duration_ms)}
                      </span>
                    </button>

                    {expanded && (
                      <div className="px-12 pb-4 pt-1 space-y-2.5 bg-slate-50/70 border-t border-slate-100">
                        <div className="flex flex-wrap gap-x-6 gap-y-1 text-[11px] text-slate-500 font-mono">
                          <span>run_id: {ev.run_id}</span>
                          {ev.thread_id && <span>thread_id: {ev.thread_id}</span>}
                        </div>
                        {ev.input_summary && (
                          <div>
                            <div className="text-[11px] font-medium text-slate-500">Input Summary</div>
                            <p className="text-slate-800 mt-0.5 whitespace-pre-wrap">{ev.input_summary}</p>
                          </div>
                        )}
                        {ev.output_summary && (
                          <div>
                            <div className="text-[11px] font-medium text-slate-500">Output Summary</div>
                            <p className="text-slate-800 mt-0.5 whitespace-pre-wrap">{ev.output_summary}</p>
                          </div>
                        )}
                        {ev.detail !== undefined && (
                          <pre className="rounded-lg bg-slate-950 text-slate-100 p-3 text-[11px] overflow-x-auto max-h-56">
                            {JSON.stringify(ev.detail, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Memory Explorer Tab */}
      {subTab === "memory" && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Long-Term Memory Explorer</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Stored durable facts retrieved across runs · backend: <span className="font-mono">{memoryBackend}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadMemory()}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
            >
              Refresh Memory
            </button>
          </div>
          {memoryFacts.length === 0 ? (
            <div className="p-10 text-center">
              <h3 className="text-sm font-semibold text-slate-900">No long-term facts stored yet</h3>
              <p className="text-xs text-slate-500 mt-1">
                Completed Guarded Graph runs extract durable, secret-free facts here automatically.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                    <th className="py-2.5 pl-6 pr-3">Entity</th>
                    <th className="py-2.5 px-3">Type</th>
                    <th className="py-2.5 px-3">Content</th>
                    <th className="py-2.5 px-3 text-right">Confidence</th>
                    <th className="py-2.5 pl-3 pr-6">Source Run</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {memoryFacts.map((fact) => (
                    <tr key={fact.fact_id} className="hover:bg-slate-50/70">
                      <td className="py-3 pl-6 pr-3 font-medium text-slate-900 whitespace-nowrap">
                        {fact.entity}
                      </td>
                      <td className="py-3 px-3 text-slate-500 whitespace-nowrap">
                        {fact.entity_type}
                      </td>
                      <td className="py-3 px-3 text-slate-700 max-w-md">{fact.content}</td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                        {Number.isFinite(fact.confidence) ? fact.confidence.toFixed(2) : "—"}
                      </td>
                      <td className="py-3 pl-3 pr-6 font-mono text-teal-700 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => inspectRunAudit(fact.source_run_id)}
                          className="hover:underline"
                        >
                          {fact.source_run_id}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
