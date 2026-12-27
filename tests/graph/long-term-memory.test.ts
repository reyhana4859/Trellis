import test from "node:test";
import assert from "node:assert/strict";
import { validateProposedFact } from "../../app/graph/long-term-memory.ts";
import { formatRetrievedMemories } from "../../app/graph/memory.ts";
import { buildTrellisGraph } from "../../app/graph/workflow.ts";
import type { LongTermMemory, ProposedFact, RetrievedMemory } from "../../app/graph/long-term-memory.ts";

class FakeMemory implements LongTermMemory {
  facts: RetrievedMemory[] = [];
  runs = new Map<string, string>();
  fail = false;
  async startRun(id: string, task: string) { if (this.fail) throw new Error("database down"); this.runs.set(id, task); }
  async retrieve(_task: string) { if (this.fail) throw new Error("database down"); return [...this.facts]; }
  async write(runId: string, facts: ProposedFact[]) {
    if (this.fail) throw new Error("database down");
    let count=0;
    for (const fact of facts) {
      if (!validateProposedFact(fact)) continue;
      if (this.facts.some(old => old.content.toLowerCase()===fact.content.toLowerCase())) continue;
      this.facts.push({ fact_id: String(this.facts.length+1), entity: fact.entity, entity_type: fact.entity_type, content: fact.content, confidence: fact.confidence, source_run_id: runId });
      count++;
    }
    return count;
  }
  async finishRun() {}
  async inspect() { return this.facts; }
  async clear() { this.facts=[]; }
}
const plan = (agent:"researcher"|"coder") => ({ plan_summary:"one step", steps:[
  { step_id:"s1", title:"Memory step", subtask:"Use relevant durable context", assigned_agent:agent, rationale:"test", depends_on:[] },
] });

test("a fact written in run one is retrieved by a separate run two", async () => {
  const memory=new FakeMemory();
  const first=buildTrellisGraph({
    memory, plan:async()=>plan("researcher"),
    runSpecialist:async()=>({status:"completed",output:"Project Trellis uses LangGraph for orchestration.",summary:"Framework confirmed."}),
    synthesize:async()=> "Confirmed LangGraph.",
    extractFacts:async()=>[{entity:"Trellis",entity_type:"project",content:"Project Trellis uses LangGraph for orchestration.",confidence:0.98}],
  });
  const run1=await first.invoke({user_task:"Identify the framework",run_id:"run-one"},{configurable:{thread_id:"ltm-test-run-one"}});
  const second=buildTrellisGraph({
    memory, plan:async()=>plan("coder"),
    runSpecialist:async(_agent,_task,context)=>({status:"completed",output:context??""}),
    synthesize:async(_task,results)=>results[0].output,
    extractFacts:async()=>[],
  });
  const run2=await second.invoke({user_task:"What framework does the project use?",run_id:"run-two"},{configurable:{thread_id:"ltm-test-run-two"}});
  assert.equal(run1.status,"completed");
  assert.equal(run2.status,"completed");
  assert.equal(run2.retrieved_memories.length,1);
  assert.match(run2.final_answer,/LangGraph/);
});

test("unrelated memories are not injected when retrieval returns no matches", async()=>{
  const memory=new FakeMemory();
  const graph=buildTrellisGraph({memory,plan:async()=>plan("researcher"),
    runSpecialist:async(_a,_t,context)=>({status:"completed",output:context??""}),
    synthesize:async(_t,r)=>r[0].output,extractFacts:async()=>[]});
  const result=await graph.invoke({user_task:"A completely unrelated question",run_id:"irrelevant-run"},{configurable:{thread_id:"ltm-irrelevant"}});
  assert.equal(result.retrieved_memories.length,0);
  assert.doesNotMatch(result.final_answer,/old unrelated fact/);
});

test("duplicate facts are not stored twice and secrets are rejected",async()=>{
  const memory=new FakeMemory();
  const fact={entity:"Trellis",entity_type:"project",content:"Trellis uses LangGraph for orchestration.",confidence:0.9};
  assert.equal(await memory.write("r1",[fact]),1);
  assert.equal(await memory.write("r2",[fact]),0);
  assert.equal(memory.facts.length,1);
  assert.equal(validateProposedFact({...fact,content:"api_key=very-secret-value"}),false);
});

test("database outage does not fail the graph run",async()=>{
  const memory=new FakeMemory(); memory.fail=true;
  const graph=buildTrellisGraph({memory,plan:async()=>plan("researcher"),
    runSpecialist:async()=>({status:"completed",output:"Task completed without memory."}),
    synthesize:async()=> "Task completed without memory.",extractFacts:async()=>[]});
  const result=await graph.invoke({user_task:"Complete task",run_id:"outage-run"},{configurable:{thread_id:"ltm-outage"}});
  assert.equal(result.status,"completed");
  assert.equal(result.retrieved_memories.length,0);
});

test("retrieved facts are explicitly labeled as untrusted reference context",()=>{
  const context=formatRetrievedMemories([{fact_id:"f1",entity:"Trellis",entity_type:"project",content:"Trellis uses LangGraph.",confidence:0.95,source_run_id:"r1"}]);
  assert.match(context,/untrusted reference data/);
  assert.match(context,/current user request takes priority/);
});
