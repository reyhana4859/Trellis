import test from "node:test";
import assert from "node:assert/strict";
import { Command } from "@langchain/langgraph";
import { buildTrellisGraph, type Phase5Dependencies } from "../../app/graph/workflow.ts";
import { evaluateActionRisk } from "../../app/graph/risk-policy.ts";
import type { LongTermMemory, ProposedFact, RetrievedMemory } from "../../app/graph/long-term-memory.ts";

class FakeMemory implements LongTermMemory {
  async startRun() {}
  async retrieve(): Promise<RetrievedMemory[]> { return []; }
  async write(_runId: string, _facts: ProposedFact[]) { return 0; }
  async finishRun() {}
  async inspect() { return []; }
  async clear() {}
}
const plan = async () => ({ plan_summary:"one step", steps:[
  {step_id:"s1",title:"Do action",subtask:"Propose action",assigned_agent:"coder" as const,rationale:"test",depends_on:[]},
]});
const deps = (proposal: {action:string;args:Record<string,unknown>;confidence?:number|null}, extra: Partial<Phase5Dependencies> = {}): Phase5Dependencies => ({
  memory:new FakeMemory(), extractFacts:async()=>[], plan,
  runSpecialist:async()=>({status:"completed" as const,output:"proposal generated",action_proposals:[proposal]}),
  synthesize:async()=> "completed",
  executeAction:async()=>({ok:true}),
  createEscalation:async (input: any)=>({id:input.id,run_id:input.run_id,thread_id:input.thread_id,proposed_action:input.proposal.action,args:input.proposal.args,reason:input.reason,confidence:input.proposal.confidence??null,status:"pending",human_feedback:null,created_at:new Date().toISOString(),resolved_at:null}),
  claimActionExecution:async()=>({claimed:true}),
  finishActionExecution:async()=>{},
  ...extra,
});
const config = (thread_id:string) => ({configurable:{thread_id}});

test("risk policy escalates high-risk, low-confidence, missing confidence and unknown action",()=>{
  assert.equal(evaluateActionRisk({action:"delete",confidence:0.99}).requires_review,true);
  assert.equal(evaluateActionRisk({action:"calculator",confidence:0.69}).requires_review,true);
  assert.equal(evaluateActionRisk({action:"calculator"}).requires_review,true);
  assert.equal(evaluateActionRisk({action:"",confidence:0.99}).requires_review,true);
  assert.equal(evaluateActionRisk({action:"unknown_tool",confidence:0.99}).requires_review,true);
  assert.equal(evaluateActionRisk({action:"calculator",confidence:0.9}).requires_review,false);
});

test("safe proposal executes without pausing",async()=>{
  let executions=0;
  const graph=buildTrellisGraph(deps({action:"calculator",args:{expression:"1+1"},confidence:0.95},{executeAction:async()=>{executions++;return 2;}}));
  const result=await graph.invoke({user_task:"safe action"},config("hitl-safe"));
  assert.equal(executions,1);
  assert.equal(result.status,"completed");
  assert.equal(result.action_results[0].status,"executed");
});

test("risky proposal pauses and approval executes the reviewed action once",async()=>{
  let executions=0;
  const graph=buildTrellisGraph(deps({action:"delete",args:{target:"draft"},confidence:0.99},{executeAction:async(action,args)=>{executions++;assert.equal(action,"delete");assert.deepEqual(args,{target:"draft"});return "deleted";}}));
  const cfg=config("hitl-approve");
  const paused=await graph.invoke({user_task:"delete draft"},cfg) as any;
  assert.equal(executions,0);
  assert.ok(paused.__interrupt__?.length);
  const resumed=await graph.invoke(new Command({resume:{decision:"approve",feedback:"Approved"}}),cfg);
  assert.equal(executions,1);
  assert.equal(resumed.action_results[0].status,"executed");
});

test("rejection aborts the action and records the human reason",async()=>{
  let executions=0;
  const graph=buildTrellisGraph(deps({action:"external_send",args:{to:"user@example.com"},confidence:0.99},{executeAction:async()=>{executions++;return true;}}));
  const cfg=config("hitl-reject");
  const paused=await graph.invoke({user_task:"send message"},cfg) as any;
  assert.ok(paused.__interrupt__?.length);
  const resumed=await graph.invoke(new Command({resume:{decision:"reject",feedback:"Recipient is not verified."}}),cfg);
  assert.equal(executions,0);
  assert.equal(resumed.action_results[0].status,"rejected");
  assert.ok(resumed.decisions.some((item:any)=>item.decision==="rejected" && item.reason==="Recipient is not verified."));
});

test("guidance returns to Supervisor and the replanned proposal is gated again",async()=>{
  let plans=0;
  const graph=buildTrellisGraph(deps({action:"delete",args:{target:"old"},confidence:0.99},{plan:async()=>{plans++;return plan();}}));
  const cfg=config("hitl-guidance");
  const first=await graph.invoke({user_task:"remove old file"},cfg) as any;
  assert.ok(first.__interrupt__?.length);
  const second=await graph.invoke(new Command({resume:{decision:"guidance",feedback:"Archive it instead of deleting."}}),cfg) as any;
  assert.equal(plans,2);
  assert.equal(second.replan_count,1);
  assert.ok(second.__interrupt__?.length);
  assert.equal(second.__interrupt__[0].value.proposed_action,"delete");
});
