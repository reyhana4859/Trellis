import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Command } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { buildTrellisGraph } from "../../app/graph/workflow.ts";
import { resolveEscalation } from "../../app/graph/escalations.ts";
import type { LongTermMemory, ProposedFact, RetrievedMemory } from "../../app/graph/long-term-memory.ts";

const enabled = Boolean(process.env.HITL_POSTGRES_TEST === "1" && process.env.DATABASE_URL);
class EmptyMemory implements LongTermMemory {
  async startRun() {}
  async retrieve(): Promise<RetrievedMemory[]> { return []; }
  async write(_runId:string,_facts:ProposedFact[]) { return 0; }
  async finishRun() {}
  async inspect() { return []; }
  async clear() {}
}

test("PostgreSQL checkpoint resumes after graph rebuild and escalation cannot be resolved twice", { skip: !enabled }, async () => {
  const url = process.env.DATABASE_URL!;
  const threadId = `hitl-restart-${randomUUID()}`;
  let executions = 0;
  const base = {
    memory:new EmptyMemory(), extractFacts:async()=>[],
    plan:async()=>({plan_summary:"propose delete",steps:[{step_id:"delete-step",title:"Delete",subtask:"Propose deletion",assigned_agent:"coder" as const,rationale:"integration test",depends_on:[]}]}),
    runSpecialist:async()=>({status:"completed" as const,output:"proposed",action_proposals:[{action:"delete",args:{target:"test-record"},confidence:0.99}]}),
    synthesize:async()=>"finished",
    executeAction:async()=>{executions++;return "executed";},
  };
  const saver1 = PostgresSaver.fromConnString(url);
  await saver1.setup();
  try {
    const graph1 = buildTrellisGraph({...base,checkpointer:saver1});
    const config = {configurable:{thread_id:threadId}};
    const paused = await graph1.invoke({user_task:"delete test record"},config) as any;
    assert.ok(paused.__interrupt__?.length);
    assert.equal(executions,0);
    const escalationId = paused.__interrupt__[0].value.escalation_id as string;
    const approved = await resolveEscalation(escalationId,"approved","Integration test approval");
    assert.ok(approved);
    const secondResolution = await resolveEscalation(escalationId,"rejected","Must not overwrite approval");
    assert.equal(secondResolution,null);

    // Simulate a process restart: compile a fresh graph with a fresh PostgreSQL saver.
    const saver2 = PostgresSaver.fromConnString(url);
    await saver2.setup();
    try {
      const graph2 = buildTrellisGraph({...base,checkpointer:saver2});
      const resumed = await graph2.invoke(new Command({resume:{decision:"approve",feedback:"Integration test approval"}}),config);
      assert.equal(executions,1);
      assert.equal(resumed.action_results[0].status,"executed");
    } finally { await saver2.end(); }
  } finally { await saver1.end(); }
});
