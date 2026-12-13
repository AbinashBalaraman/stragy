/**
 * Durable storage for the operator's AI choice.
 *
 * Rendering hosts wipe the container filesystem on every deploy and cold start,
 * so an in-memory choice is not a setting. This module gives the settings store
 * one place to read and write the provider/model pair, chosen at startup:
 *
 *   postgres  DATABASE_URL is set and reachable (Neon, or any Postgres)
 *   file      STORAGE_MODE=local-file with a persistent STORAGE_PATH
 *   memory    neither: the choice works for this process only
 *
 * Keys are never stored here. They stay in process memory.
 */
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import path from 'node:path';

export interface StoredChoice { provider: string; model: string | null; updatedAt: string }
export type PersistenceKind = 'postgres' | 'file' | 'memory';

export interface SettingsBackend {
  readonly kind: PersistenceKind;
  load(): Promise<StoredChoice | null>;
  save(choice: StoredChoice): Promise<void>;
  clear(): Promise<void>;
  close(): Promise<void>;
}

const TABLE = 'stragy_ai_settings';
const ROW = 'active';

class MemoryBackend implements SettingsBackend {
  readonly kind = 'memory' as const;
  private value: StoredChoice | null = null;
  async load() { return this.value; }
  async save(choice: StoredChoice) { this.value = { ...choice }; }
  async clear() { this.value = null; }
  async close() { /* nothing to close */ }
}

class FileBackend implements SettingsBackend {
  readonly kind = 'file' as const;
  constructor(private filePath: string) {}
  async load(): Promise<StoredChoice | null> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as Partial<StoredChoice>;
      if (!parsed || typeof parsed.provider !== 'string') return null;
      return { provider: parsed.provider, model: typeof parsed.model === 'string' ? parsed.model : null, updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString() };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }
  async save(choice: StoredChoice): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const temporary = this.filePath + '.tmp';
    await writeFile(temporary, JSON.stringify({ schemaVersion: 1, ...choice }, null, 2), 'utf8');
    await rename(temporary, this.filePath);
  }
  async clear(): Promise<void> {
    await this.save({ provider: 'none', model: null, updatedAt: new Date().toISOString() });
  }
  async close() { /* nothing to close */ }
}

class PostgresBackend implements SettingsBackend {
  readonly kind = 'postgres' as const;
  private constructor(private pool: import('pg').Pool) {}

  static async open(connectionString: string): Promise<PostgresBackend | null> {
    try {
      const { Pool } = await import('pg');
      const needsSsl = !/^postgres(ql)?:\/\/[^@]*@(localhost|127\.0\.0\.1)/.test(connectionString);
      const pool = new Pool({ connectionString, max: 2, idleTimeoutMillis: 15_000, connectionTimeoutMillis: 8_000, ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}) });
      const client = await pool.connect();
      try {
        await client.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
          id text PRIMARY KEY,
          provider text NOT NULL,
          model text,
          updated_at timestamptz NOT NULL DEFAULT now()
        )`);
      } finally { client.release(); }
      return new PostgresBackend(pool);
    } catch {
      // A typed-out DATABASE_URL that cannot connect must not stop the app from
      // starting; the caller falls back and reports memory persistence.
      return null;
    }
  }

  async load(): Promise<StoredChoice | null> {
    const result = await this.pool.query(`SELECT provider, model, updated_at FROM ${TABLE} WHERE id = $1`, [ROW]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      provider: String(row.provider),
      model: row.model == null ? null : String(row.model),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async save(choice: StoredChoice): Promise<void> {
    await this.pool.query(
      `INSERT INTO ${TABLE} (id, provider, model, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (id) DO UPDATE SET provider = EXCLUDED.provider, model = EXCLUDED.model, updated_at = now()`,
      [ROW, choice.provider, choice.model],
    );
  }

  async clear(): Promise<void> {
    await this.pool.query(`DELETE FROM ${TABLE} WHERE id = $1`, [ROW]);
  }

  async close(): Promise<void> { await this.pool.end(); }
}

export async function openSettingsBackend(options: { databaseUrl?: string; filePath?: string }): Promise<SettingsBackend> {
  if (options.databaseUrl) {
    const backend = await PostgresBackend.open(options.databaseUrl);
    if (backend) return backend;
    console.warn('[ai-settings] DATABASE_URL is set but unreachable; falling back to local persistence.');
  }
  if (options.filePath) return new FileBackend(options.filePath);
  return new MemoryBackend();
}
