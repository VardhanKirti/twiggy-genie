import { AppError } from "../lib/errors.js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { schema } from "./schema.js";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export interface DbHandle { withConversationLock?: (id: string, fn: () => Promise<void>) => Promise<void>; db: Db; close: () => Promise<void> }

const migrationsFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../drizzle");

/** Which server a connection string points at. Host and port only: the user name and password are never read out. */
export function databaseTarget(url: string): string {
  try { const u = new URL(url); return `${u.hostname}:${u.port || 5432}`; }
  catch { return "unreadable connection string"; }
}

/**
 * A new or sleeping database can miss the first attempt, so startup tries three times. Each failure names the server it
 * tried, which is what tells a wrong setting apart from a slow database.
 */
export async function firstConnection(url: string, probe: () => Promise<unknown>, attempts = 3, pauseMs = 3000): Promise<void> {
  const target = databaseTarget(url);
  console.log(JSON.stringify({ level: "info", msg: "database_connecting", target }));
  for (let attempt = 1; ; attempt++) {
    try { await probe(); return; }
    catch (e) {
      console.error(JSON.stringify({ level: "warn", msg: "database_unreachable", target, attempt, code: (e as { code?: string }).code, error: String((e as Error).message).replace(/postgres(ql)?:\/\/\S+/g, "[connection string]").slice(0, 200) }));
      if (attempt >= attempts) throw e;
      await new Promise((done) => setTimeout(done, pauseMs));
    }
  }
}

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
    // Managed Postgres (Neon free tier) suspends when idle and drops its connections. Without an 'error' listener, a dropped IDLE
    // connection is an unhandled event that kills the Node process; with it, the pool simply discards the client and reconnects.
    // Short idle timeout: stale connections are closed by us first, and the database is allowed to sleep. The connect timeout covers a cold wake-up.
    const poolOpts = { connectionString: opts.url, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 15_000 };
    const onPoolError = (name: string) => (e: Error) => console.error(JSON.stringify({ level: "warn", msg: "pg_pool_idle_client_error", pool: name, error: String(e.message).slice(0, 200) }));
    const pool = new pg.Pool({ ...poolOpts, max: 10 });
    pool.on("error", onPoolError("main"));
    const db = drizzle(pool, { schema });
    await firstConnection(opts.url, () => pool.query("select 1"));
    await migrate(db, { migrationsFolder });
    // Separate connections keep long chat turns from exhausting the commerce pool.
    const locks = new pg.Pool({ ...poolOpts, max: 4, connectionTimeoutMillis: 5000 });
    locks.on("error", onPoolError("locks"));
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
