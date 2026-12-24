# Trellis — Agent Orchestration System

Multi-agent orchestration platform built incrementally from the Agent Orchestration Build Blueprint.

## Completed Phases

### Phase 0 — Foundation
- Modular repository layout (`config/`, `app/`, `src/`, `server.ts`, `Dockerfile`, `docker-compose.yml`)
- Declarative YAML configuration (`config/agents.yaml`, `config/tools.yaml`) merged with environment variables
- Structured JSON + in-memory ring-buffer logging (`app/logger.ts`)
- Swappable LLM provider layer (`app/llm/provider.ts`) supporting Gemini (default), OpenAI, and Anthropic without hard-coding a single vendor
- Health check endpoint (`GET /health` and `GET /api/health`)

### Phase 1 — Single Agent + Tools
- Base tool-calling agent runtime (`app/agents/base.ts`) executing an iterative `decide -> call tool -> observe result -> finalize` loop
- Built-in safe server-side tools (`app/tools/`):
  - `calculator` — Safe recursive-descent math parser (no `eval`)
  - `web_search` — Grounded search with source citations
  - `file_reader` — Sandboxed project file and directory reader
  - `code_analyzer` — Deterministic static code & JSON analyzer
- Direct testing endpoint (`POST /api/agent/run`) and Single Agent Lab UI

### Phase 2 — Supervisor + Delegation
- Supervisor agent (`app/graph/supervisor.ts`) that decomposes multi-step tasks into observable, debuggable JSON plans
- Three configured specialist agents (`app/agents/researcher.ts`, `app/agents/coder.ts`, `app/agents/reviewer.ts`)
- Dynamic task routing with context handoff between dependent steps and Supervisor final synthesis
- Streaming (`POST /api/tasks/stream`) and REST (`POST /api/tasks`, `GET /api/tasks/:id`) endpoints plus the Supervisor Studio UI

## Upcoming Roadmap
- Phase 3: Shared Graph State (LangGraph-style state graph)
- Phase 4: Short-term Memory
- Phase 5: Long-term Memory (PostgreSQL + ChromaDB)
- Phase 6: Human-in-the-Loop Escalation
- Phase 7: Audit Log + Full Queue
- Phase 8: Reflection, Parallel Execution, Cost Tracking

## Quick Start

```bash
npm install
npm run dev
```

Health check:
```bash
curl http://localhost:3000/health
```
