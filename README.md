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
