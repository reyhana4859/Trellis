import React, { useState } from "react";
import { ChevronDown, ChevronRight, Play } from "lucide-react";
import type { AgentConfigItem, AgentRunResult, ToolConfigItem } from "../types";
import { MarkdownOutput } from "./MarkdownOutput";

interface SingleAgentLabProps {
  agents: AgentConfigItem[];
  tools: ToolConfigItem[];
  onRefreshHistory: () => void;
}

const PHASE1_PRESETS = [
  {
    label: "Compound Growth Math",
    prompt:
      "Compute the 5-year compound interest earned on $48,500 at 7% annual interest using (48500 * 1.07^5) - 48500, rounded to 2 decimal places, and state the final balance.",
  },
  {
    label: "Read agents.yaml",
    prompt:
      "Read config/agents.yaml using the workspace file reader and summarize every configured agent, its role, and its assigned tools.",
  },
  {
    label: "Analyze Code Safety",
    prompt:
      "Analyze this JavaScript snippet for security issues and line metrics using the code_analyzer tool:\n\nexport function runExpr(input) {\n  return eval(input);\n}",
  },
];

export const SingleAgentLab: React.FC<SingleAgentLabProps> = ({
  agents,
  tools,
  onRefreshHistory,
}) => {
  const selectableAgents = agents.filter((a) => a.name !== "supervisor");
  const [selectedAgent, setSelectedAgent] = useState("general_assistant");
  const [enabledTools, setEnabledTools] = useState<string[]>([
    "calculator",
    "web_search",
    "file_reader",
    "code_analyzer",
  ]);
  const [prompt, setPrompt] = useState(PHASE1_PRESETS[0].prompt);
  const [isRunning, setIsRunning] = useState(false);
  const [runResult, setRunResult] = useState<AgentRunResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expandedCalls, setExpandedCalls] = useState<Record<string, boolean>>({});

  const handleSelectAgent = (name: string) => {
    setSelectedAgent(name);
    const found = selectableAgents.find((a) => a.name === name);
    if (found && found.tools.length > 0) {
      setEnabledTools(found.tools);
    }
  };

  const toggleTool = (toolName: string) => {
    setEnabledTools((prev) =>
      prev.includes(toolName) ? prev.filter((t) => t !== toolName) : [...prev, toolName]
    );
  };

  const handleRunAgent = async () => {
    if (!prompt.trim() || isRunning) return;
    setIsRunning(true);
    setError(null);
    setExpandedCalls({});

    try {
      const res = await fetch("/api/agent/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: selectedAgent,
          task: prompt.trim(),
          tools: enabledTools,
        }),
      });
      const data = (await res.json()) as AgentRunResult & { error?: string };
      if (!res.ok && !data.run_id) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setRunResult(data);
      if (data.status === "failed" && data.error) {
        setError(data.error);
      }
      onRefreshHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 mb-5">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-slate-900">
              Single Agent + Tools Lab
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              Phase 1 sandbox to verify the iterative tool-calling loop (agent decides, executes tool, observes output, and produces a final answer).
            </p>
          </div>
          {runResult && (
            <div className="text-xs font-mono text-slate-500 tabular-nums whitespace-nowrap shrink-0">
              {runResult.iterations} iteration{runResult.iterations === 1 ? "" : "s"} ·{" "}
              {runResult.tool_calls.length} tool call{runResult.tool_calls.length === 1 ? "" : "s"} ·{" "}
              {runResult.duration_ms}ms
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 mb-4">
          <div className="lg:col-span-5">
            <label
              htmlFor="agent-select"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Agent Profile (from config/agents.yaml)
            </label>
            <select
              id="agent-select"
              value={selectedAgent}
              disabled={isRunning}
              onChange={(e) => handleSelectAgent(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15"
            >
              {selectableAgents.map((a) => (
                <option key={a.name} value={a.name}>
                  {a.display_name} — {a.role}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-7">
            <div className="text-xs font-medium text-slate-700 mb-1.5">
              Bound Tools (click to toggle)
            </div>
            <div className="flex flex-wrap gap-2">
              {tools.map((tool) => {
                const active = enabledTools.includes(tool.name);
                return (
                  <button
                    key={tool.name}
                    type="button"
                    disabled={isRunning}
                    onClick={() => toggleTool(tool.name)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? "border-teal-700 bg-teal-50 text-teal-900"
                        : "border-slate-200 bg-white text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    {tool.name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="space-y-3">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={3}
            disabled={isRunning}
            placeholder="Give the agent a task that requires calling one or more tools..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/15 transition-colors"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500 mr-1">Tool tests:</span>
              {PHASE1_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={isRunning}
                  onClick={() => setPrompt(preset.prompt)}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={isRunning || !prompt.trim()}
              onClick={handleRunAgent}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              {isRunning ? "Running Tool Loop..." : "Run Single Agent"}
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-4 px-3.5 py-2.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800">
            <span className="font-semibold">Error:</span> {error}
          </div>
        )}
      </section>

      {!runResult && !isRunning ? (
        <section className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <h3 className="text-base font-semibold text-slate-900">
            Ready to test Phase 1 tool execution
          </h3>
          <p className="text-sm text-slate-600 mt-1.5 max-w-lg mx-auto">
            Run any task requiring arithmetic, file inspection, code hygiene checks, or grounded search to inspect the agent's live decision loop and tool payloads.
          </p>
        </section>
      ) : isRunning ? (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <div className="text-xs font-medium text-amber-700">
            Executing tool-calling loop...
          </div>
          <div className="h-10 bg-slate-100 rounded animate-pulse" />
          <div className="h-24 bg-slate-100 rounded animate-pulse" />
        </section>
      ) : runResult ? (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Tool Calls & Loop Steps */}
          <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-slate-900">
                Tool-Calling Loop Trace
              </h2>
              <span className="text-xs text-slate-500 font-mono">
                {runResult.provider} / {runResult.model}
              </span>
            </div>

            {runResult.tool_calls.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                The agent answered directly without invoking any external tools.
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                {runResult.tool_calls.map((tc, index) => {
                  const open = expandedCalls[tc.id] ?? index === 0;
                  return (
                    <div key={tc.id} className="p-5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedCalls((prev) => ({ ...prev, [tc.id]: !open }))
                        }
                        className="w-full flex items-center justify-between gap-3 text-left"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {open ? (
                            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          <span className="text-xs font-mono text-slate-400 tabular-nums">
                            Iter {tc.iteration}
                          </span>
                          <span className="text-sm font-mono font-semibold text-slate-900 truncate">
                            {tc.tool_name}
                          </span>
                        </div>
                        <span
                          className={`text-xs font-mono tabular-nums whitespace-nowrap shrink-0 ${
                            tc.ok ? "text-emerald-700" : "text-red-700"
                          }`}
                        >
                          {tc.ok ? "OK" : "Error"} · {tc.duration_ms}ms
                        </span>
                      </button>

                      {open && (
                        <div className="mt-3 space-y-3">
                          <div>
                            <div className="text-[11px] font-medium text-slate-500 mb-1">
                              Tool Input Arguments
                            </div>
                            <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto">
                              {JSON.stringify(tc.arguments, null, 2)}
                            </pre>
                          </div>
                          <div>
                            <div className="text-[11px] font-medium text-slate-500 mb-1">
                              Returned Tool Result
                            </div>
                            <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto max-h-60">
                              {JSON.stringify(tc.result, null, 2)}
                            </pre>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right: Final Answer */}
          <section className="xl:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Agent Final Answer</h2>
              <span
                className={`text-xs font-medium ${
                  runResult.status === "completed" ? "text-emerald-700" : "text-red-700"
                }`}
              >
                {runResult.status === "completed" ? "Completed" : "Failed"}
              </span>
            </div>
            <div className="p-6">
              {runResult.final_answer ? (
                <MarkdownOutput content={runResult.final_answer} />
              ) : (
                <p className="text-sm text-red-700">{runResult.error || "No response generated."}</p>
              )}
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
};
