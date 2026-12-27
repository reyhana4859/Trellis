import React, { useCallback, useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import { RunHistoryView } from "./components/RunHistoryView";
import { SingleAgentLab } from "./components/SingleAgentLab";
import { SupervisorStudio } from "./components/SupervisorStudio";
import { SystemConfigView } from "./components/SystemConfigView";
import { HumanReviewView } from "./components/HumanReviewView";
import { AuditQueueView } from "./components/AuditQueueView";
import { AdvancedView } from "./components/AdvancedView";
import type { ConfigResponse, HealthResponse, SupervisorTaskRecord } from "./types";

type ActiveView = "supervisor" | "single_agent" | "audit_queue" | "advanced" | "system" | "history" | "human_review";

const NAV_ITEMS: Array<{ id: ActiveView; label: string; phaseNote: string }> = [
  { id: "supervisor", label: "Supervisor Studio", phaseNote: "Phase 2" },
  { id: "single_agent", label: "Single Agent Lab", phaseNote: "Phase 1" },
  { id: "human_review", label: "Human Review", phaseNote: "Phase 6" },
  { id: "audit_queue", label: "Audit & Queue", phaseNote: "Phase 7" },
  { id: "advanced", label: "Advanced", phaseNote: "Phase 8" },
  { id: "history", label: "Run History", phaseNote: "Session" },
  { id: "system", label: "System & Config", phaseNote: "Phase 0" },
];

const ROADMAP_PHASES = [
  { num: 0, name: "Foundation", done: true },
  { num: 1, name: "Single Agent + Tools", done: true },
  { num: 2, name: "Supervisor + Delegation", done: true },
  { num: 3, name: "Shared Graph State", done: true },
  { num: 4, name: "Short-term Memory", done: true },
  { num: 5, name: "Long-term Memory", done: true },
  { num: 6, name: "Human Escalation", done: true },
  { num: 7, name: "Audit Log + UI + Queue", done: true },
  { num: 8, name: "Advanced Features", done: true },
];

export function App() {
  const [activeView, setActiveView] = useState<ActiveView>("supervisor");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [tasks, setTasks] = useState<SupervisorTaskRecord[]>([]);
  const [activeTask, setActiveTask] = useState<SupervisorTaskRecord | null>(null);

  const loadSystemData = useCallback(async () => {
    try {
      const [healthRes, configRes] = await Promise.all([
        fetch("/api/health"),
        fetch("/api/config"),
      ]);
      if (healthRes.ok) {
        setHealth((await healthRes.json()) as HealthResponse);
      }
      if (configRes.ok) {
        setConfig((await configRes.json()) as ConfigResponse);
      }
    } catch {
      // Keep previous state on transient network hiccup
    }
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      const res = await fetch("/api/tasks");
      if (res.ok) {
        const data = (await res.json()) as { tasks: SupervisorTaskRecord[] };
        setTasks(data.tasks);
      }
    } catch {
      // Ignore transient errors
    }
  }, []);

  useEffect(() => {
    loadSystemData();
    loadHistory();
  }, [loadSystemData, loadHistory]);

  const activeNavMeta = NAV_ITEMS.find((item) => item.id === activeView) ?? NAV_ITEMS[0];

  const handleInspectHistoryTask = (task: SupervisorTaskRecord) => {
    setActiveTask(task);
    setActiveView("supervisor");
  };

  const handlePrimaryHeaderAction = () => {
    if (activeView === "supervisor") {
      setActiveTask(null);
    } else if (activeView === "system") {
      loadSystemData();
    } else {
      setActiveView("supervisor");
      setActiveTask(null);
    }
  };

  const primaryActionLabel =
    activeView === "system" ? "Refresh Health" : "New Task";

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-slate-200">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <button
            type="button"
            onClick={() => setActiveView("supervisor")}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Trellis
          </button>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1">
          {NAV_ITEMS.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  isActive
                    ? "bg-teal-50 text-teal-900"
                    : "text-slate-600 hover:bg-slate-100/70 hover:text-slate-900"
                }`}
              >
                <span>{item.label}</span>
                <span className="text-[11px] font-mono text-slate-400">
                  {item.phaseNote}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Quiet Build Roadmap Footer */}
        <div className="px-6 py-5 border-t border-slate-200">
          <div className="text-xs font-semibold text-slate-900 mb-3">
            Build Progress
          </div>
          <ol className="space-y-1.5 text-xs">
            {ROADMAP_PHASES.map((phase) => (
              <li
                key={phase.num}
                className="flex items-center justify-between gap-2"
              >
                <span
                  className={
                    phase.done ? "text-slate-800 font-medium" : "text-slate-400"
                  }
                >
                  <span className="font-mono tabular-nums mr-1.5">
                    0{phase.num}.
                  </span>
                  {phase.name}
                </span>
                <span
                  className={`font-mono text-[11px] ${
                    phase.done ? "text-teal-700" : "text-slate-300"
                  }`}
                >
                  {phase.done ? "Done" : "Next"}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/30"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-64 max-w-[80vw] bg-white border-r border-slate-200 flex flex-col z-50">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-bold tracking-tight text-slate-900">
                Trellis
              </span>
              <button
                type="button"
                aria-label="Close navigation"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-slate-500 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const isActive = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveView(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg ${
                      isActive
                        ? "bg-teal-50 text-teal-900"
                        : "text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    <span>{item.label}</span>
                    <span className="text-[11px] font-mono text-slate-400">
                      {item.phaseNote}
                    </span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Viewport */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Bar Contract: Contextual breadcrumb left + 1 primary action right */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-8 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 whitespace-nowrap">Trellis</span>
              <span className="text-slate-300" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 truncate">
                {activeNavMeta.label}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={handlePrimaryHeaderAction}
            className="px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700 focus-visible:ring-offset-2"
          >
            {primaryActionLabel}
          </button>
        </header>

        <main className="flex-1 max-w-[1280px] w-full mx-auto px-4 sm:px-8 py-6 sm:py-8">
          {activeView === "supervisor" && (
            <SupervisorStudio
              activeTask={activeTask}
              onTaskUpdated={setActiveTask}
              onRefreshHistory={loadHistory}
            />
          )}

          {activeView === "single_agent" && (
            <SingleAgentLab
              agents={config?.agents ?? []}
              tools={config?.tools ?? []}
              onRefreshHistory={loadHistory}
            />
          )}

          {activeView === "system" && (
            <SystemConfigView
              config={config}
              health={health}
              onRefreshSystem={loadSystemData}
            />
          )}

          {activeView === "human_review" && <HumanReviewView />}

          {activeView === "audit_queue" && (
            <AuditQueueView onOpenHumanReview={() => setActiveView("human_review")} />
          )}

          {activeView === "advanced" && (
            <AdvancedView onOpenTaskResult={handleInspectHistoryTask} />
          )}

          {activeView === "history" && (
            <RunHistoryView
              tasks={tasks}
              onInspectTask={handleInspectHistoryTask}
              onStartNewTask={() => {
                setActiveTask(null);
                setActiveView("supervisor");
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
