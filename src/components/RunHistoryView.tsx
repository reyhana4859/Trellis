import React, { useMemo, useState } from "react";
import { ArrowUpRight, Search } from "lucide-react";
import type { SupervisorTaskRecord } from "../types";

interface RunHistoryViewProps {
  tasks: SupervisorTaskRecord[];
  onInspectTask: (task: SupervisorTaskRecord) => void;
  onStartNewTask: () => void;
}

export const RunHistoryView: React.FC<RunHistoryViewProps> = ({
  tasks,
  onInspectTask,
  onStartNewTask,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [modeFilter, setModeFilter] = useState<"all" | "supervisor" | "single_agent">("all");

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((t) => {
      if (modeFilter !== "all" && t.mode !== modeFilter) return false;
      if (!q) return true;
      return (
        t.user_input.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.plan_summary.toLowerCase().includes(q)
      );
    });
  }, [tasks, searchQuery, modeFilter]);

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              Execution Run History
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Inspect past Phase 1 single-agent runs and Phase 2 Supervisor delegation runs from the active session.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by task or run ID..."
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-white text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none w-56"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: "all", label: "All Runs" },
                  { id: "supervisor", label: "Supervisor" },
                  { id: "single_agent", label: "Single Agent" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setModeFilter(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    modeFilter === tab.id
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <h3 className="text-base font-semibold text-slate-900">
              {tasks.length === 0 ? "No orchestration runs recorded yet" : "No matching runs"}
            </h3>
            <p className="text-sm text-slate-600 mt-1 max-w-md mx-auto">
              {tasks.length === 0
                ? "Submit a task in Supervisor Studio or Single Agent Lab to record plans, tool calls, and specialist outputs."
                : "Adjust your search query or mode filter to view recorded runs."}
            </p>
            {tasks.length === 0 && (
              <button
                type="button"
                onClick={onStartNewTask}
                className="mt-5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors"
              >
                Open Supervisor Studio
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                  <th className="py-2.5 pl-6 pr-3">Run ID</th>
                  <th className="py-2.5 px-3">Mode</th>
                  <th className="py-2.5 px-3">Task Prompt</th>
                  <th className="py-2.5 px-3 text-right">Steps</th>
                  <th className="py-2.5 px-3 text-right">Tools</th>
                  <th className="py-2.5 px-3 text-right">Duration</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 pl-3 pr-6 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filtered.map((task) => (
                  <tr
                    key={task.id}
                    onClick={() => onInspectTask(task)}
                    className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                  >
                    <td className="py-3 pl-6 pr-3 font-mono text-slate-600 whitespace-nowrap">
                      {task.id}
                    </td>
                    <td className="py-3 px-3 text-slate-700 whitespace-nowrap">
                      {task.mode === "supervisor" ? "Phase 2 · Supervisor" : "Phase 1 · Single"}
                    </td>
                    <td className="py-3 px-3 text-slate-900 max-w-md truncate">
                      {task.user_input}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                      {task.plan.length}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                      {task.tool_calls_count}
                    </td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {task.duration_ms < 1000
                        ? `${task.duration_ms}ms`
                        : `${(task.duration_ms / 1000).toFixed(2)}s`}
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <span
                        className={`font-medium capitalize ${
                          task.status === "completed"
                            ? "text-emerald-700"
                            : task.status === "failed"
                            ? "text-red-700"
                            : "text-amber-700"
                        }`}
                      >
                        {task.status}
                      </span>
                    </td>
                    <td className="py-3 pl-3 pr-6 text-right">
                      <span className="inline-flex items-center gap-1 text-teal-700 font-medium">
                        Open
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
