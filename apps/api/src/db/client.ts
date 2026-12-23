import { AppError } from "../lib/errors.js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { schema } from "./schema.js";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export interface DbHandle { withConversationLock?: (id: string, fn: () => Promise<void>) => Promise<void>; db: Db; close: () => Promise<void> }

const migrationsFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../drizzle");

/**
 * url set  → real PostgreSQL (Neon/Supabase/CI service container).
 * no url   → PGlite (real Postgres compiled to WASM): in-memory when dataDir is undefined, else on disk.
 * Same schema and migrations either way.
 */
export async function createDb(opts: { url?: string | undefined; dataDir?: string | undefined } = {}): Promise<DbHandle> {
  if (opts.url) {
    const { default: pg } = await import("pg");
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { migrate } = await import("drizzle-orm/node-postgres/migrator");
    const pool = new pg.Pool({ connectionString: opts.url, max: 10 });
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder });
    // Separate connections keep long chat turns from exhausting the commerce pool.
    const locks = new pg.Pool({ connectionString: opts.url, max: 4, connectionTimeoutMillis: 5000 });
    return {
      db: db as unknown as Db,
      async withConversationLock(id, fn) {
        const client = await locks.connect();
        try {
          await client.query("BEGIN");
          const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired", [id]);
          if (!lock.rows[0].acquired) throw new AppError("CONFLICT", "A reply is already in progress.", {}, 409);
          await fn();
        } finally {
          try { await client.query("ROLLBACK"); client.release(); }
          catch { client.release(true); }
        }
      },
      close: async () => { await Promise.all([locks.end(), pool.end()]); },
    };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const client = new PGlite(opts.dataDir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as Db, close: () => client.close() };
}
