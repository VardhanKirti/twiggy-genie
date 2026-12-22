import { createDb } from "./client.js";
import { seed } from "./seed.js";
import { loadEnv } from "../env.js";

const env = loadEnv();
const h = await createDb({ url: env.DATABASE_URL, dataDir: env.DATABASE_URL ? undefined : env.PGLITE_DIR });
console.log(await seed(h.db));
await h.close();
