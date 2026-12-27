import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import { ChromaClient } from "chromadb";
import pg from "pg";
import { logger } from "../logger.ts";

export interface RetrievedMemory {
  fact_id: string; entity: string; entity_type: string; content: string;
  confidence: number; source_run_id: string; distance?: number;
}
export interface ProposedFact {
  entity: string; entity_type: string; content: string; confidence: number; key?: string;
}
export interface LongTermMemory {
  startRun(runId: string, task: string): Promise<void>;
  retrieve(task: string): Promise<RetrievedMemory[]>;
  write(runId: string, facts: ProposedFact[]): Promise<number>;
  finishRun(runId: string, status: string, finalResult: string): Promise<void>;
  inspect(limit?: number): Promise<unknown[]>;
  clear(): Promise<void>;
}
export interface MemoryOptions {
  embed?: (text: string) => Promise<number[]>;
  retrieveThreshold?: number;
  topK?: number;
}
const SECRET_PATTERN = /\b(api[_ -]?key|secret|password|passwd|access[_ -]?token|private[_ -]?key)\b\s*[:=]/i;
export function validateProposedFact(fact: ProposedFact): boolean {
  return Boolean(fact.entity?.trim() && fact.entity_type?.trim() &&
    fact.content?.trim().length >= 12 && fact.content.length <= 1200 &&
    Number.isFinite(fact.confidence) && fact.confidence >= 0.65 &&
    fact.confidence <= 1 && !SECRET_PATTERN.test(fact.content) &&
    !/^\s*(user|assistant|system)\s*:/im.test(fact.content));
}
function normalize(value: string) { return value.trim().toLocaleLowerCase().replace(/\s+/g, " "); }

export class PostgresChromaMemory implements LongTermMemory {
  private pool: pg.Pool;
  private chroma: ChromaClient;
  private collectionPromise: ReturnType<ChromaClient["getOrCreateCollection"]> | null = null;
  private embedFn: (text: string) => Promise<number[]>;
  private threshold: number;
  private topK: number;

  constructor(options: MemoryOptions = {}) {
    this.pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    this.chroma = new ChromaClient({
      host: process.env.CHROMA_HOST || "localhost",
      port: Number(process.env.CHROMA_PORT || 8000),
      ssl: process.env.CHROMA_SSL === "true",
    });
    this.embedFn = options.embed ?? (async (text) => {
      if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is required for memory embeddings.");
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      const response = await ai.models.embedContent({
        model: process.env.MEMORY_EMBEDDING_MODEL || "gemini-embedding-001",
        contents: text,
      });
      const values = response.embeddings?.[0]?.values;
      if (!values?.length) throw new Error("Embedding provider returned an empty vector.");
      return values;
    });
    this.threshold = options.retrieveThreshold ?? Number(process.env.MEMORY_DISTANCE_THRESHOLD ?? 0.35);
    this.topK = options.topK ?? Number(process.env.MEMORY_TOP_K ?? 5);
  }

  private collection() {
    this.collectionPromise ??= this.chroma.getOrCreateCollection({
      name: process.env.CHROMA_COLLECTION || "trellis_facts",
      metadata: { "hnsw:space": "cosine" },
    });
    return this.collectionPromise;
  }

  async migrate(): Promise<void> {
    await this.pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    const version = "001_long_term_memory";
    const applied = await this.pool.query("SELECT version FROM schema_migrations WHERE version=$1", [version]);
    if (applied.rowCount) return;
    const migrationPath = path.resolve(process.cwd(), "migrations/001_long_term_memory.sql");
    const sql = fs.readFileSync(migrationPath, "utf-8");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(version) VALUES($1) ON CONFLICT DO NOTHING", [version]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }

  async startRun(runId: string, task: string): Promise<void> {
    await this.migrate();
    await this.pool.query(
      `INSERT INTO runs(id, task, status) VALUES($1,$2,'running')
       ON CONFLICT(id) DO UPDATE SET task=EXCLUDED.task,status='running',updated_at=NOW()`,
      [runId, task],
    );
  }

  async retrieve(task: string): Promise<RetrievedMemory[]> {
    const vector = await this.embedFn(task);
    const collection = await this.collection();
    const matches = await collection.query({ queryEmbeddings: [vector], nResults: this.topK, include: ["metadatas", "distances"] });
    const ids = matches.ids[0] ?? [];
    const distances = matches.distances?.[0] ?? [];
    const candidates = ids.map((id, index) => ({ id, distance: distances[index] ?? 1 }))
      .filter(item => item.distance <= this.threshold);
    if (!candidates.length) return [];
    const { rows } = await this.pool.query(
      `SELECT f.id AS fact_id,e.name AS entity,e.type AS entity_type,f.content,
              f.confidence,f.source_run_id
       FROM facts f JOIN entities e ON e.id=f.entity_id
       WHERE f.id = ANY($1::uuid[]) AND f.status='active'`,
      [candidates.map(item => item.id)],
    );
    const distanceById = new Map(candidates.map(item => [item.id, item.distance]));
    return rows.map(row => ({ ...row, distance: distanceById.get(row.fact_id) }));
  }

  async write(runId: string, facts: ProposedFact[]): Promise<number> {
    let stored = 0;
    for (const fact of facts.filter(validateProposedFact)) {
      const client = await this.pool.connect();
      let inserted: { id: string; entity_id: string } | undefined;
      try {
        await client.query("BEGIN");
        const entityResult = await client.query(
          `INSERT INTO entities(id,name,type) VALUES(gen_random_uuid(),$1,$2)
           ON CONFLICT (lower(name),lower(type)) DO UPDATE SET name=EXCLUDED.name
           RETURNING id`, [fact.entity.trim(), fact.entity_type.trim()],
        );
        const entityId = entityResult.rows[0].id as string;
        const duplicate = await client.query(
          `SELECT id FROM facts WHERE entity_id=$1 AND status='active' AND lower(trim(content))=lower(trim($2)) LIMIT 1`,
          [entityId, fact.content.trim()],
        );
        if (duplicate.rowCount) { await client.query("COMMIT"); continue; }
        const id = randomUUID();
        if (fact.key?.trim()) {
          await client.query(
            `UPDATE facts SET status='superseded',superseded_by=$3,updated_at=NOW()
             WHERE entity_id=$1 AND fact_key=$2 AND status='active'`,
            [entityId, fact.key.trim(), id],
          );
        }
        await client.query(
          `INSERT INTO facts(id,entity_id,content,fact_key,source_run_id,confidence)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [id, entityId, fact.content.trim(), fact.key?.trim() || null, runId, fact.confidence],
        );
        await client.query("COMMIT");
        inserted = { id, entity_id: entityId };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
      if (inserted) {
        const embedding = await this.embedFn(fact.content);
        const collection = await this.collection();
        await collection.add({
          ids: [inserted.id], embeddings: [embedding], documents: [fact.content],
          metadatas: [{ fact_id: inserted.id, entity_id: inserted.entity_id, source_run_id: runId }],
        });
        stored += 1;
      }
    }
    return stored;
  }

  async finishRun(runId: string, status: string, finalResult: string): Promise<void> {
    await this.pool.query("UPDATE runs SET status=$2,final_result=$3,updated_at=NOW() WHERE id=$1", [runId, status, finalResult]);
  }
  async inspect(limit = 50): Promise<unknown[]> {
    const { rows } = await this.pool.query(
      `SELECT f.id AS fact_id,e.name AS entity,e.type AS entity_type,f.content,
              f.confidence,f.status,f.source_run_id,f.created_at
       FROM facts f JOIN entities e ON e.id=f.entity_id
       ORDER BY f.created_at DESC LIMIT $1`, [Math.max(1, Math.min(limit, 500))],
    );
    return rows;
  }
  async clear(): Promise<void> {
    await this.pool.query("TRUNCATE facts, entities, runs CASCADE");
    try { await (await this.collection()).delete({ where: {} }); }
    catch (error) { logger.warn("memory", "Could not clear Chroma collection", { error: String(error) }); }
  }
  async close(): Promise<void> { await this.pool.end(); }
}

class InMemoryLongTermMemory implements LongTermMemory {
  private runs = new Map<string, { task: string; status: string; finalResult?: string }>();
  private facts: Array<RetrievedMemory & { key?: string; status: "active" | "superseded"; created_at: string }> = [];

  async startRun(runId: string, task: string): Promise<void> {
    this.runs.set(runId, { task, status: "running" });
  }
  async retrieve(task: string): Promise<RetrievedMemory[]> {
    const terms = new Set(normalize(task).split(" ").filter(t => t.length > 2));
    if (!terms.size) return [];
    return this.facts
      .filter(f => f.status === "active")
      .map(f => {
        const hay = normalize(`${f.entity} ${f.content}`);
        let hits = 0;
        for (const term of terms) if (hay.includes(term)) hits += 1;
        return { fact: f, hits };
      })
      .filter(item => item.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 5)
      .map(({ fact }) => ({
        fact_id: fact.fact_id, entity: fact.entity, entity_type: fact.entity_type,
        content: fact.content, confidence: fact.confidence, source_run_id: fact.source_run_id,
      }));
  }
  async write(runId: string, facts: ProposedFact[]): Promise<number> {
    let stored = 0;
    for (const fact of facts.filter(validateProposedFact)) {
      const entity = fact.entity.trim();
      const entityType = fact.entity_type.trim();
      const content = fact.content.trim();
      const duplicate = this.facts.some(
        f => f.status === "active" && normalize(f.entity) === normalize(entity) && normalize(f.content) === normalize(content),
      );
      if (duplicate) continue;
      if (fact.key?.trim()) {
        for (const existing of this.facts) {
          if (existing.status === "active" && normalize(existing.entity) === normalize(entity) && existing.key === fact.key.trim()) {
            existing.status = "superseded";
          }
        }
      }
      this.facts.push({
        fact_id: randomUUID(), entity, entity_type: entityType, content,
        confidence: fact.confidence, source_run_id: runId, key: fact.key?.trim() || undefined,
        status: "active", created_at: new Date().toISOString(),
      });
      stored += 1;
    }
    return stored;
  }
  async finishRun(runId: string, status: string, finalResult: string): Promise<void> {
    const existing = this.runs.get(runId);
    if (existing) this.runs.set(runId, { ...existing, status, finalResult });
  }
  async inspect(limit = 50): Promise<unknown[]> {
    return [...this.facts].reverse().slice(0, Math.max(1, Math.min(limit, 500)));
  }
  async clear(): Promise<void> {
    this.facts = [];
    this.runs.clear();
  }
  async close(): Promise<void> {}
}

let defaultStore: PostgresChromaMemory | InMemoryLongTermMemory | null = null;
export function getLongTermMemory(): PostgresChromaMemory | InMemoryLongTermMemory {
  if (!defaultStore) {
    if (process.env.DATABASE_URL) {
      defaultStore = new PostgresChromaMemory();
    } else {
      logger.warn("memory", "DATABASE_URL not set; using in-memory long-term memory store");
      defaultStore = new InMemoryLongTermMemory();
    }
  }
  return defaultStore;
}
