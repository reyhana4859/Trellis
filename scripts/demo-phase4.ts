import { buildTrellisGraph } from "../app/graph/workflow.ts";

const graph = buildTrellisGraph({
  plan: async () => ({
    plan_summary: "Research produces a code; coder consumes it.",
    steps: [
      { step_id: "research_code", title: "Find launch code", subtask: "Return the verified launch code ORBIT-731.", assigned_agent: "researcher", rationale: "Create a concrete fact for the next step.", depends_on: [] },
      { step_id: "use_code", title: "Use launch code", subtask: "Read the previous result and repeat its launch code.", assigned_agent: "coder", rationale: "Demonstrate within-run memory.", depends_on: ["research_code"] },
    ],
  }),
  runSpecialist: async (agent, _task, context) => {
    if (agent === "researcher") {
      return { status: "completed", output: "Verified launch code: ORBIT-731", summary: "Launch code verified.", data: { launchCode: "ORBIT-731" } };
    }
    const received = context?.includes("ORBIT-731") ?? false;
    if (!received) return { status: "failed", output: "", error: "Coder did not receive the research output." };
    return { status: "completed", output: "Coder received and used launch code ORBIT-731.", summary: "Used the upstream launch code.", data: { usedLaunchCode: "ORBIT-731" } };
  },
  synthesize: async (_task, results) => results.map(result => result.output).join("\n"),
});

const result = await graph.invoke(
  { user_task: "Demonstrate short-term memory between two agents." },
  { configurable: { thread_id: `phase4-demo-${Date.now()}` } },
);
console.log(JSON.stringify({
  status: result.status,
  agentResults: result.results.map(({ agent, step_id, summary, data, status }) => ({ agent, step_id, summary, data, status })),
  finalAnswer: result.final_answer,
}, null, 2));
if (result.status !== "completed" || !result.results.some(item => item.agent === "coder" && item.output.includes("ORBIT-731"))) {
  process.exitCode = 1;
}
