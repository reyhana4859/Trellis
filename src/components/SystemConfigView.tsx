import React, { useEffect, useState } from "react";
import { Check, RefreshCw, X } from "lucide-react";
import type {
  ConfigResponse,
  HealthResponse,
  LogEntry,
  LogLevel,
  VerifyResponse,
} from "../types";

interface SystemConfigViewProps {
  config: ConfigResponse | null;
  health: HealthResponse | null;
  onRefreshSystem: () => Promise<void>;
}

type FileTab = "agentsYaml" | "toolsYaml" | "dockerComposeYaml" | "tree";

export const SystemConfigView: React.FC<SystemConfigViewProps> = ({
  config,
  health,
  onRefreshSystem,
}) => {
  const [activeFileTab, setActiveFileTab] = useState<FileTab>("agentsYaml");
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logFilter, setLogFilter] = useState<LogLevel | "all">("all");
  const [verifyResult, setVerifyResult] = useState<VerifyResponse | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isReloading, setIsReloading] = useState(false);

  const fetchLogs = async (level: LogLevel | "all") => {
    try {
      const qs = level === "all" ? "" : `?level=${level}`;
      const res = await fetch(`/api/logs${qs}`);
      if (res.ok) {
        const data = (await res.json()) as { logs: LogEntry[] };
        setLogs(data.logs);
      }
    } catch {
      // Ignore transient fetch errors
    }
  };

  const runVerification = async () => {
    setIsVerifying(true);
    try {
      const res = await fetch("/api/verify", { method: "POST" });
      if (res.ok) {
        const data = (await res.json()) as VerifyResponse;
        setVerifyResult(data);
        await fetchLogs(logFilter);
      }
    } finally {
      setIsVerifying(false);
    }
  };

  const handleReloadConfig = async () => {
    setIsReloading(true);
    try {
      await fetch("/api/config/reload", { method: "POST" });
      await onRefreshSystem();
      await fetchLogs(logFilter);
    } finally {
      setIsReloading(false);
    }
  };

  useEffect(() => {
    fetchLogs(logFilter);
  }, [logFilter]);

  useEffect(() => {
    runVerification();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fileContent = () => {
    if (!config) return "Loading configuration...";
    if (activeFileTab === "agentsYaml") return config.raw_files.agentsYaml;
    if (activeFileTab === "toolsYaml") return config.raw_files.toolsYaml;
    if (activeFileTab === "dockerComposeYaml") return config.raw_files.dockerComposeYaml;
    return config.workspace_tree.join("\n");
  };

  return (
    <div className="space-y-6">
      {/* Phase 0 Health & Summary Row */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-200">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              System Foundation & Configuration
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Phase 0 runtime health, YAML configuration files, swappable LLM provider status, and structured server logs.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleReloadConfig}
              disabled={isReloading}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isReloading ? "animate-spin" : ""}`} />
              Reload YAML
            </button>
            <button
              type="button"
              onClick={runVerification}
              disabled={isVerifying}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-teal-700 hover:bg-teal-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {isVerifying ? "Checking..." : "Run Checkpoint Check"}
            </button>
          </div>
        </div>

        {/* Clean 4-column summary strip separated by hairlines */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 pt-5">
          <div className="py-2 lg:py-0 lg:pr-6">
            <div className="text-xs text-slate-500">Health Endpoint</div>
            <div className="text-lg font-semibold text-emerald-700 mt-1 font-mono">
              {health?.status === "ok" ? "200 OK" : "Checking..."}
            </div>
            <div className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
              GET /health · uptime {health?.uptime_seconds ?? 0}s
            </div>
          </div>

          <div className="py-2 lg:py-0 lg:px-6">
            <div className="text-xs text-slate-500">Registered Agents</div>
            <div className="text-lg font-semibold text-slate-900 mt-1 font-mono tabular-nums">
              {health?.agents_count ?? 0}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              Supervisor + 3 Specialists + Phase 1 Agent
            </div>
          </div>

          <div className="py-2 lg:py-0 lg:px-6">
            <div className="text-xs text-slate-500">Registered Tools</div>
            <div className="text-lg font-semibold text-slate-900 mt-1 font-mono tabular-nums">
              {health?.tools_count ?? 0}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              calculator, web_search, file_reader, code_analyzer
            </div>
          </div>

          <div className="py-2 lg:py-0 lg:pl-6">
            <div className="text-xs text-slate-500">Swappable Providers</div>
            <div className="text-lg font-semibold text-slate-900 mt-1 capitalize">
              {health?.default_provider ?? "gemini"}
            </div>
            <div className="text-xs text-slate-500 mt-0.5">
              Gemini {health?.providers_available.gemini ? "Ready" : "Unset"} · OpenAI{" "}
              {health?.providers_available.openai ? "Ready" : "Optional"} · Anthropic{" "}
              {health?.providers_available.anthropic ? "Ready" : "Optional"}
            </div>
          </div>
        </div>
      </section>

      {/* Automated Phase 0-2 Checkpoints */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-baseline justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Phase 0, 1 & 2 Verification Checkpoints
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Live server verification against the blueprint "Done when" criteria.
            </p>
          </div>
          {verifyResult && (
            <span
              className={`text-xs font-medium whitespace-nowrap ${
                verifyResult.all_passed ? "text-emerald-700" : "text-red-700"
              }`}
            >
              {verifyResult.checks.filter((c) => c.passed).length} / {verifyResult.checks.length} Passed
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-2.5 pl-6 pr-3">Phase</th>
                <th className="py-2.5 px-3">Checkpoint</th>
                <th className="py-2.5 px-3">Verification Detail</th>
                <th className="py-2.5 pl-3 pr-6 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {(verifyResult?.checks ?? []).map((item) => (
                <tr key={item.id} className="hover:bg-slate-50/60">
                  <td className="py-3 pl-6 pr-3 font-mono text-xs text-slate-500 whitespace-nowrap tabular-nums">
                    Phase {item.phase}
                  </td>
                  <td className="py-3 px-3 font-medium text-slate-900 text-xs">
                    {item.label}
                  </td>
                  <td className="py-3 px-3 text-xs text-slate-600">{item.detail}</td>
                  <td className="py-3 pl-3 pr-6 text-right whitespace-nowrap">
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-medium ${
                        item.passed ? "text-emerald-700" : "text-red-700"
                      }`}
                    >
                      {item.passed ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <X className="w-3.5 h-3.5" />
                      )}
                      {item.passed ? "Passed" : "Failed"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Split: YAML & Skeleton Inspector + Live Structured Logs */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Config & Repo Inspector */}
        <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Configuration & Skeleton
            </h2>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: "agentsYaml", label: "agents.yaml" },
                  { id: "toolsYaml", label: "tools.yaml" },
                  { id: "dockerComposeYaml", label: "docker-compose" },
                  { id: "tree", label: "Files" },
                ] as Array<{ id: FileTab; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveFileTab(tab.id)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    activeFileTab === tab.id
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <pre className="p-5 bg-slate-900 text-slate-100 text-xs font-mono leading-relaxed overflow-x-auto max-h-[420px]">
            <code>{fileContent()}</code>
          </pre>
        </section>

        {/* Structured Server Logs */}
        <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900">Structured Logs</h2>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(["all", "info", "warn", "error"] as Array<LogLevel | "all">).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLogFilter(lvl)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap shrink-0 ${
                    logFilter === lvl
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
          </div>

          <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
            {logs.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                No log entries match the selected filter.
              </div>
            ) : (
              logs.map((entry) => (
                <div
                  key={entry.id}
                  className="px-5 py-2.5 flex items-baseline justify-between gap-3 text-xs hover:bg-slate-50/70"
                >
                  <div className="min-w-0">
                    <span
                      className={`font-mono font-medium uppercase mr-2 ${
                        entry.level === "error"
                          ? "text-red-700"
                          : entry.level === "warn"
                          ? "text-amber-700"
                          : "text-teal-700"
                      }`}
                    >
                      {entry.level}
                    </span>
                    <span className="font-mono text-slate-500 mr-2">{entry.module}</span>
                    <span className="text-slate-800">{entry.message}</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                    {new Date(entry.timestamp).toLocaleTimeString([], {
                      hour12: false,
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    })}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
