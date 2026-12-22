import { defineConfig } from "vitest/config";
// With TEST_DATABASE_URL (real PostgreSQL) all files share one database, so files must not run concurrently.
export default defineConfig({ test: { testTimeout: 60000, hookTimeout: 60000, pool: "forks", fileParallelism: !process.env.TEST_DATABASE_URL } });
