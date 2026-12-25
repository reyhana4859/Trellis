import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, XCircle, MessageSquareText, RefreshCw, ShieldAlert } from "lucide-react";

interface Escalation {
  id: string; run_id: string; thread_id: string; proposed_action: string;
  args: Record<string, unknown>; reason: string; confidence: number | null;
  status: string; human_feedback: string | null; created_at: string;
}
export const HumanReviewView: React.FC = () => {
  const [items,setItems] = useState<Escalation[]>([]);
  const [feedback,setFeedback] = useState<Record<string,string>>({});
  const [busy,setBusy] = useState<string | null>(null);
  const [error,setError] = useState("");
  const [task,setTask] = useState("");
  const [starting,setStarting] = useState(false);
  const [lastRun,setLastRun] = useState<{thread_id:string;status:string}|null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/hitl/escalations/pending");
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not load pending reviews.");
      setItems(body.escalations ?? []); setError("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  },[]);
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(),5000); return () => window.clearInterval(timer); },[load]);
  const startTask = async () => {
    if (!task.trim() || starting) return;
    setStarting(true); setError("");
    try {
      const response = await fetch("/api/hitl/tasks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({task:task.trim()})});
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not start the LangGraph task.");
      setLastRun({thread_id:body.thread_id,status:body.status});
      setTask("");
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setStarting(false); }
  };
  const resolve = async (item: Escalation, decision: "approve"|"reject"|"guidance") => {
    const note = feedback[item.id]?.trim() ?? "";
    if (decision !== "approve" && !note) { setError("Add a reason for rejection or guidance first."); return; }
    setBusy(item.id); setError("");
    try {
      const response = await fetch(`/api/hitl/escalations/${item.id}/resolve`, {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({decision,feedback:note}),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not resolve escalation.");
      setItems(current => current.filter(row => row.id !== item.id));
      setFeedback(current => { const next = {...current}; delete next[item.id]; return next; });
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(null); }
  };
  return <div className="space-y-6">
    <div className="flex items-center justify-between gap-3">
      <div><h1 className="text-xl font-semibold text-slate-900">Human Review Queue</h1>
        <p className="text-sm text-slate-500 mt-1">Review agent-proposed actions before they execute.</p></div>
      <button onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"><RefreshCw className="h-4 w-4"/> Refresh</button>
    </div>
    <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
      <div><h2 className="text-sm font-semibold text-slate-900">Run a Phase 6 task</h2><p className="mt-1 text-xs text-slate-500">LangGraph specialists can propose actions; the risk gate routes uncertain or high-risk actions here.</p></div>
      <textarea value={task} onChange={e=>setTask(e.target.value)} rows={2} placeholder="Describe the task for the Supervisor..." className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100"/>
      <div className="flex items-center gap-3"><button disabled={!task.trim()||starting} onClick={()=>void startTask()} className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50">{starting?"Starting...":"Start guarded task"}</button>
      {lastRun && <span className="text-xs text-slate-500">Last run: {lastRun.status} · thread {lastRun.thread_id}</span>}</div>
    </section>
    {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
    {items.length === 0 ? <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center">
      <ShieldAlert className="mx-auto h-8 w-8 text-slate-400"/><h2 className="mt-3 text-sm font-semibold text-slate-800">No pending approvals</h2>
      <p className="mt-1 text-sm text-slate-500">Risky or uncertain agent actions will appear here.</p>
    </div> : <div className="space-y-4">
      {items.map(item => <article key={item.id} className="rounded-xl border border-amber-200 bg-white shadow-sm overflow-hidden">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div><div className="flex items-center gap-2"><ShieldAlert className="h-4 w-4 text-amber-600"/><h2 className="font-semibold text-slate-900">{item.proposed_action}</h2></div>
            <p className="mt-1 text-xs text-slate-500">Run {item.run_id} · Agent review required</p></div>
          <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">Pending</span>
        </div>
        <div className="space-y-4 px-5 py-4">
          <div><h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Arguments</h3><pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-slate-950 p-3 text-xs text-slate-100">{JSON.stringify(item.args,null,2)}</pre></div>
          <div><h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Why this was escalated</h3><p className="mt-1 text-sm text-slate-800">{item.reason}</p></div>
          <p className="text-xs text-slate-500">Agent confidence: {item.confidence == null ? "Unknown" : item.confidence.toFixed(2)} · Thread: {item.thread_id}</p>
          <label className="block"><span className="text-xs font-semibold text-slate-600">Reason for rejection or guidance</span>
            <textarea value={feedback[item.id] ?? ""} onChange={e => setFeedback(current => ({...current,[item.id]:e.target.value}))} rows={2} placeholder="Explain what should change or why this action is rejected..." className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100"/></label>
          <div className="flex flex-wrap gap-2">
            <button disabled={busy===item.id} onClick={() => void resolve(item,"approve")} className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50"><CheckCircle2 className="h-4 w-4"/> Approve</button>
            <button disabled={busy===item.id} onClick={() => void resolve(item,"reject")} className="inline-flex items-center gap-2 rounded-lg bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"><XCircle className="h-4 w-4"/> Reject</button>
            <button disabled={busy===item.id} onClick={() => void resolve(item,"guidance")} className="inline-flex items-center gap-2 rounded-lg border border-teal-700 px-3 py-2 text-sm font-medium text-teal-800 hover:bg-teal-50 disabled:opacity-50"><MessageSquareText className="h-4 w-4"/> Provide Guidance</button>
          </div>
        </div>
      </article>)}
    </div>}
  </div>;
};
