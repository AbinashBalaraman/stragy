import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  AgentDisplayMessageSchema,
  AgentThreadSchema,
  AgentThreadSummarySchema,
  type AgentDisplayMessage,
  type AgentThread,
  type AgentThreadSummary,
} from '../../shared/contracts/agent-chat';
import type { PersistenceKind } from './settingsDb';

/** Minimal OpenAI-compatible history item persisted for later turns. Images are never stored. */
export type StoredModelMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[] }
  | { role: 'tool'; tool_call_id: string; name?: string; content: string };

export interface AgentThreadRecord extends Omit<AgentThread, 'messageCount'> {
  clientId: string;
  modelHistory: StoredModelMessage[];
}

const MAX_THREADS_PER_CLIENT = 40;
const MAX_DISPLAY_MESSAGES = 240;
const MAX_MODEL_MESSAGES = 160;
const MAX_MODEL_HISTORY_CHARS = 220_000;
const MAX_MODEL_MESSAGE_CHARS = 16_000;

const nowIso = () => new Date().toISOString();

function trimModelMessage(message: StoredModelMessage): StoredModelMessage {
  if (message.role === 'user') return { role: 'user', content: message.content.slice(0, MAX_MODEL_MESSAGE_CHARS) };
  if (message.role === 'assistant') return {
    role: 'assistant',
    content: (message.content ?? '').slice(0, MAX_MODEL_MESSAGE_CHARS),
    ...(message.tool_calls?.length ? {
      tool_calls: message.tool_calls.slice(0, 8).map(call => ({
        id: call.id.slice(0, 128),
        type: 'function' as const,
        function: {
          name: call.function.name.slice(0, 64),
          arguments: call.function.arguments.slice(0, 32_000),
        },
      })),
    } : {}),
  };
  return {
    role: 'tool',
    tool_call_id: message.tool_call_id.slice(0, 128),
    ...(message.name ? { name: message.name.slice(0, 64) } : {}),
    content: message.content.slice(0, MAX_MODEL_MESSAGE_CHARS),
  };
}

/** Keep the newest history that fits. A leading tool result is dropped so the
 * next user turn does not start with an orphaned tool-call result. */
export function trimModelHistory(messages: StoredModelMessage[]): StoredModelMessage[] {
  let list = messages.slice(-MAX_MODEL_MESSAGES).map(trimModelMessage);
  const size = () => list.reduce((sum, message) => sum + JSON.stringify(message).length, 0);
  while (list.length > 2 && (size() > MAX_MODEL_HISTORY_CHARS || list.length > MAX_MODEL_MESSAGES)) list = list.slice(1);
  while (list.length && list[0].role === 'tool') list = list.slice(1);
  if (list.length && list[0].role === 'assistant' && list[0].tool_calls?.length) {
    // Remove an assistant tool-call block whose tool results were trimmed.
    const first = list[0];
    if (!first.tool_calls?.every(call => list.some(message => message.role === 'tool' && message.tool_call_id === call.id))) {
      list = list.slice(1);
      while (list.length && list[0].role === 'tool') list = list.slice(1);
      if (list.length && list[0].role === 'assistant') list = list.slice(1);
    }
  }
  return list;
}

export function normaliseRecord(record: AgentThreadRecord): AgentThreadRecord {
  const display = record.messages.slice(-MAX_DISPLAY_MESSAGES).map(message => AgentDisplayMessageSchema.parse(message));
  return {
    id: record.id,
    clientId: record.clientId,
    title: record.title.slice(0, 160),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messages: display,
    modelHistory: trimModelHistory(record.modelHistory),
  };
}

export function toThreadSummary(record: AgentThreadRecord): AgentThreadSummary {
  return AgentThreadSummarySchema.parse({
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messageCount: record.messages.length,
  });
}

export function toPublicThread(record: AgentThreadRecord): AgentThread {
  return AgentThreadSchema.parse({
    ...toThreadSummary(record),
    messages: record.messages,
  });
}

export interface AgentThreadStore {
  readonly kind: PersistenceKind;
  list(clientId: string): Promise<AgentThreadSummary[]>;
  get(clientId: string, id: string): Promise<AgentThreadRecord | null>;
  create(clientId: string, title?: string): Promise<AgentThreadRecord>;
  save(record: AgentThreadRecord): Promise<AgentThreadRecord>;
  delete(clientId: string, id: string): Promise<boolean>;
  close(): Promise<void>;
}

function freshThread(clientId: string, title?: string): AgentThreadRecord {
  const at = nowIso();
  return {
    id: randomUUID(),
    clientId,
    title: (title?.trim() || 'New conversation').slice(0, 160),
    createdAt: at,
    updatedAt: at,
    messages: [],
    modelHistory: [],
  };
}

class MemoryThreadStore implements AgentThreadStore {
  readonly kind = 'memory' as const;
  protected records = new Map<string, AgentThreadRecord>();

  async list(clientId: string) {
    return [...this.records.values()]
      .filter(record => record.clientId === clientId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(toThreadSummary);
  }
  async get(clientId: string, id: string) {
    const record = this.records.get(id);
    return record && record.clientId === clientId ? normaliseRecord(structuredClone(record)) : null;
  }
  async create(clientId: string, title?: string) {
    const record = freshThread(clientId, title);
    this.records.set(record.id, record);
    const owned = [...this.records.values()].filter(row => row.clientId === clientId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const extra of owned.slice(MAX_THREADS_PER_CLIENT)) this.records.delete(extra.id);
    return structuredClone(record);
  }
  async save(record: AgentThreadRecord) {
    const next = normaliseRecord({ ...structuredClone(record), updatedAt: nowIso() });
    this.records.set(next.id, next);
    return structuredClone(next);
  }
  async delete(clientId: string, id: string) {
    const record = this.records.get(id);
    if (!record || record.clientId !== clientId) return false;
    this.records.delete(id);
    return true;
  }
  async close() { /* nothing to release */ }
}

class FileThreadStore implements AgentThreadStore {
  readonly kind = 'file' as const;
  private loaded = false;
  private records = new Map<string, AgentThreadRecord>();
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private filePath: string) {}

  private async load() {
    if (this.loaded) return;
    try {
      const raw = await readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as { records?: AgentThreadRecord[] };
      for (const record of Array.isArray(parsed.records) ? parsed.records : []) {
        if (record && typeof record.id === 'string' && typeof record.clientId === 'string') this.records.set(record.id, record);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.loaded = true;
  }
  private async flush() {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = this.filePath + '.tmp';
    await writeFile(temporary, JSON.stringify({ schemaVersion: 1, records: [...this.records.values()] }), 'utf8');
    await rename(temporary, this.filePath);
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }
  async list(clientId: string) {
    return this.serial(async () => {
      await this.load();
      return [...this.records.values()].filter(row => row.clientId === clientId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(toThreadSummary);
    });
  }
  async get(clientId: string, id: string) {
    return this.serial(async () => {
      await this.load();
      const record = this.records.get(id);
      return record && record.clientId === clientId ? normaliseRecord(structuredClone(record)) : null;
    });
  }
  async create(clientId: string, title?: string) {
    return this.serial(async () => {
      await this.load();
      const record = freshThread(clientId, title);
      this.records.set(record.id, record);
      const owned = [...this.records.values()].filter(row => row.clientId === clientId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      for (const extra of owned.slice(MAX_THREADS_PER_CLIENT)) this.records.delete(extra.id);
      await this.flush();
      return structuredClone(record);
    });
  }
  async save(record: AgentThreadRecord) {
    return this.serial(async () => {
      await this.load();
      const next = normaliseRecord({ ...structuredClone(record), updatedAt: nowIso() });
      this.records.set(next.id, next);
      await this.flush();
      return structuredClone(next);
    });
  }
  async delete(clientId: string, id: string) {
    return this.serial(async () => {
      await this.load();
      const record = this.records.get(id);
      if (!record || record.clientId !== clientId) return false;
      this.records.delete(id);
      await this.flush();
      return true;
    });
  }
  async close() { /* file writes are awaited per call */ }
}

const TABLE = 'stragy_chat_threads';

class PostgresThreadStore implements AgentThreadStore {
  readonly kind = 'postgres' as const;
  private constructor(private pool: import('pg').Pool) {}

  static async open(connectionString: string): Promise<PostgresThreadStore | null> {
    try {
      const { Pool } = await import('pg');
      const needsSsl = !/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)/.test(connectionString);
      const pool = new Pool({ connectionString, max: 2, idleTimeoutMillis: 15_000, connectionTimeoutMillis: 8_000, ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}) });
      const client = await pool.connect();
      try {
        await client.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
          id text PRIMARY KEY,
          client_id text NOT NULL,
          title text NOT NULL,
          data jsonb NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )`);
        await client.query(`CREATE INDEX IF NOT EXISTS stragy_chat_threads_client_updated ON ${TABLE} (client_id, updated_at DESC)`);
      } finally { client.release(); }
      return new PostgresThreadStore(pool);
    } catch {
      return null;
    }
  }

  async list(clientId: string) {
    const result = await this.pool.query(
      `SELECT id, title, data->'messages' AS messages, created_at, updated_at,
              jsonb_array_length(COALESCE(data->'messages','[]'::jsonb)) AS message_count
         FROM ${TABLE} WHERE client_id = $1 ORDER BY updated_at DESC LIMIT ${MAX_THREADS_PER_CLIENT}`,
      [clientId],
    );
    return result.rows.map(row => toThreadSummary({
      id: String(row.id), clientId, title: String(row.title),
      createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
      messages: Array.isArray(row.messages) ? row.messages : [], modelHistory: [],
    }));
  }
  async get(clientId: string, id: string) {
    const result = await this.pool.query(`SELECT data, created_at, updated_at FROM ${TABLE} WHERE id = $1 AND client_id = $2`, [id, clientId]);
    const row = result.rows[0];
    if (!row) return null;
    const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    return normaliseRecord({
      ...data, id, clientId,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    });
  }
  async create(clientId: string, title?: string) {
    const record = freshThread(clientId, title);
    await this.save(record);
    await this.pool.query(
      `DELETE FROM ${TABLE} WHERE client_id = $1 AND id NOT IN (
         SELECT id FROM ${TABLE} WHERE client_id = $1 ORDER BY updated_at DESC LIMIT ${MAX_THREADS_PER_CLIENT}
       )`, [clientId]);
    return record;
  }
  async save(record: AgentThreadRecord) {
    const next = normaliseRecord({ ...structuredClone(record), updatedAt: nowIso() });
    const data = { title: next.title, messages: next.messages, modelHistory: next.modelHistory, createdAt: next.createdAt, updatedAt: next.updatedAt };
    await this.pool.query(
      `INSERT INTO ${TABLE} (id, client_id, title, data, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, now())
       ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, data = EXCLUDED.data, updated_at = now()
       WHERE ${TABLE}.client_id = EXCLUDED.client_id`,
      [next.id, next.clientId, next.title, JSON.stringify(data), next.createdAt],
    );
    return next;
  }
  async delete(clientId: string, id: string) {
    const result = await this.pool.query(`DELETE FROM ${TABLE} WHERE id = $1 AND client_id = $2`, [id, clientId]);
    return (result.rowCount ?? 0) > 0;
  }
  async close() { await this.pool.end(); }
}

export async function openAgentThreadStore(options: { databaseUrl?: string; filePath?: string } = {}): Promise<AgentThreadStore> {
  if (options.databaseUrl) {
    const backend = await PostgresThreadStore.open(options.databaseUrl);
    if (backend) return backend;
    console.warn('[agent-threads] DATABASE_URL is set but unreachable; falling back to local thread storage.');
  }
  if (options.filePath) return new FileThreadStore(options.filePath);
  return new MemoryThreadStore();
}

export { MemoryThreadStore };
