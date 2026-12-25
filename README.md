# Trellis — Multi-Agent Orchestration System

Trellis is a multi-agent orchestration platform built with LangGraph. It supports specialist agents, shared graph state, short-term conversational memory, and persistent long-term memory.

## Tech Stack

- TypeScript / Node.js
- LangGraph — agent orchestration
- PostgreSQL — structured persistent memory
- ChromaDB — semantic vector search
- Gemini — memory embeddings
- React — frontend
- Docker Compose — local infrastructure

## Completed Phases

### Phase 0 — Foundation
- Modular repository structure.
- YAML-based agent and tool configuration.
- Structured logging.
- Swappable LLM provider layer.
- Health-check endpoints.

### Phase 1 — Single Agent + Tools
- Iterative tool-calling agent runtime.
- Calculator, web search, file reader, and code analyzer tools.
- Agent testing endpoint and Single Agent Lab UI.

### Phase 2 — Supervisor + Delegation
- Supervisor decomposes tasks into execution plans.
- Researcher, Coder, and Reviewer specialist agents.
- Dynamic task routing and context handoff.
- Final response synthesis.
- REST and streaming task endpoints.

### Phase 3 — Shared Graph State
- Shared state schema across graph nodes.
- Centralized workflow execution.
- Consistent task and specialist-result tracking.
- State-based coordination between agents.

### Phase 4 — Short-term Memory
- Context retention within a single graph execution.
- Previous task information made available to later agents.
- Bounded memory context to control prompt size.
- Memory-aware Supervisor and specialist execution.

### Phase 5 — Long-term Memory
- PostgreSQL stores runs, entities, and structured facts.
- ChromaDB stores embeddings for semantic retrieval.
- PostgreSQL remains the source of truth.
- Memory retrieval happens before Supervisor planning.
- Relevant memories are passed to agents as contextual information, not instructions.
- Durable facts are extracted and stored after successful execution.
- Duplicate facts are skipped and conflicting facts can supersede older facts.
- Retrieval and storage failures are handled without stopping the graph.
- Cross-run retrieval verified using real PostgreSQL and ChromaDB instances.

## Architecture

```text
                  User Task
                      |
                      v
              Memory Retrieval
             (PostgreSQL + ChromaDB)
                      |
                      v
                  Supervisor
                      |
                      v
                Execution Plan
                      |
                      v
               Specialist Agents
          (Researcher / Coder / Reviewer)
                      |
                      v
                Final Synthesis
                      |
                      v
                 Memory Write
             (PostgreSQL + ChromaDB)
                      |
                      v
                Completed Response
```

## Phase 5 — Local Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

```bash
cp .env.example .env
```

Add the required API credentials to `.env`.

### 3. Start PostgreSQL and ChromaDB

```bash
docker compose up -d
```

### 4. Run database migrations

```bash
node --env-file=.env --import tsx --input-type=module -e "import { PostgresChromaMemory } from './app/graph/long-term-memory.ts'; const memory = new PostgresChromaMemory(); await memory.migrate(); await memory.close(); console.log('Migration completed');"
```

### 5. Run the persistent memory demo

```bash
node --env-file=.env --import tsx scripts/demo-phase5.ts
```

The demo verifies that a fact stored during the first graph run can be retrieved during a separate second run.

### 6. Inspect stored memories

```bash
node --env-file=.env --import tsx scripts/memory-admin.ts inspect
```

## Verification

```bash
npm run lint
npm test
```

## Project Status

- Phase 0: Foundation
- Phase 1: Single Agent + Tools
- Phase 2: Supervisor + Delegation
- Phase 3: Shared Graph State
- Phase 4: Short-term Memory
- Phase 5: Long-term Memory
- Phase 6: Human-in-the-Loop (planned)


## Phase 6 — Human-in-the-Loop Escalation

Phase 6 adds a mandatory action proposal and risk-review path to the LangGraph workflow.

### Action policy

- Default confidence threshold: `0.7` (`ACTION_CONFIDENCE_THRESHOLD`).
- High-risk actions are escalated by default: delete, external send, payment, database write, and code execution.
- Missing confidence, invalid confidence, missing action type, and action types outside the safe allowlist are escalated.
- Safe action allowlist is configurable with `ACTION_SAFE_ACTIONS`.
- Human-guided replans are capped by `HITL_MAX_REPLANS` (default `3`).

### Graph flow

```text
Specialist proposal → risk_gate
                       ├─ safe → execute_action → risk_gate / Supervisor
                       └─ risky → human_review (interrupt)
                                   ├─ approve → execute exact proposal
                                   ├─ reject → record rejection, abort action
                                   └─ guidance → Supervisor replans → risk_gate
```

LangGraph specialists run in proposal-only mode. The Phase 6 graph executor is the only execution path for their proposed tools. Execution uses a PostgreSQL claim ledger keyed by proposal ID to prevent duplicate attempts.

### Durable pause and resume

- Production requires `DATABASE_URL` and uses `@langchain/langgraph-checkpoint-postgres`.
- The API keeps the same `thread_id` when resuming a paused graph.
- The PostgreSQL escalation table stores the proposed action, arguments, risk reason, confidence, status, human feedback, and timestamps.
- Resolution uses a conditional PostgreSQL update from `pending`; a second resolution attempt returns a conflict.
- `migrations/002_human_escalation.sql` defines the escalation and execution-ledger tables. The API also creates these tables idempotently on first use.

### API

- `POST /api/hitl/tasks` — start a guarded LangGraph task; optionally supply a stable `thread_id`.
- `GET /api/hitl/escalations/pending` — list pending reviews.
- `GET /api/hitl/escalations/:id` — inspect an escalation.
- `POST /api/hitl/escalations/:id/resolve` — resolve with `approve`, `reject`, or `guidance` and resume the same thread.

The Human Review page lets an operator start a guarded task, inspect the proposed action and arguments, and approve, reject, or guide it.

### Configuration and verification

```env
ACTION_CONFIDENCE_THRESHOLD=0.7
HIGH_RISK_ACTIONS=delete,external_send,payment,db_write,code_execution
ACTION_SAFE_ACTIONS=calculator,web_search,file_reader,code_analyzer
HITL_MAX_REPLANS=3
```

Install the new checkpointer dependency and refresh the lockfile:

```powershell
npm.cmd install
npm.cmd run lint
npm.cmd test
```

PostgreSQL restart/recovery integration test (requires a dedicated test database):

```powershell
$env:HITL_POSTGRES_TEST = "1"
npm.cmd test
```

Do not point the integration test at production data. The action execution ledger prevents a second attempt after a proposal has been claimed; custom action adapters receive the proposal ID as their idempotency key and should pass it through to external systems for robust recovery around network failures.
