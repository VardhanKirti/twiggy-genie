import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/** Value part of a KEY=value line: handles quotes and trailing `# comments`; a bare comment means "empty". */
export function parseValue(raw: string): string {
  const v = raw.trim();
  if (v.startsWith("#")) return "";
  const q = /^(["'])(.*?)\1/.exec(v);
  if (q) return q[2]!;
  return v.replace(/\s+#.*$/, "").trim();
}

/** Minimal .env loader (no dependency); real environment variables win. Never logs values. */
function loadDotEnv(): void {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const file = path.join(root, ".env");
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    const key = m[1]!;
    const val = parseValue(m[2]!);
    if (process.env[key] === undefined && val !== "") process.env[key] = val;
  }
}

const Env = z.object({
  DATABASE_URL: z.string().optional(),
  PGLITE_DIR: z.string().default(".pglite"),
  PORT: z.coerce.number().int().default(3001),
  PUBLIC_BASE_URL: z.string().default("http://localhost:3001"),
  WEB_ORIGIN: z.string().default("http://localhost:3000"),
  /** Extra browser origins allowed to make state-changing calls (comma separated), e.g. a custom domain. */
  ALLOWED_ORIGINS: z.string().default(""),
  SIM_SPEED: z.coerce.number().positive().default(1),
  /** Delete visitor accounts and their data older than this many days (0 = keep everything). A public demo sets 7. */
  RETENTION_DAYS: z.coerce.number().int().min(0).default(0),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  NODE_ENV: z.string().default("development"),
});
export type Env = z.infer<typeof Env>;
export function loadEnv(): Env { loadDotEnv(); return Env.parse(process.env); }
