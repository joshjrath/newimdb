import { defineConfig } from "vitest/config";
import path from "node:path";

/** Runs scripts/perf/*.perf.ts against a synthetic library copy (PERF_DB). */
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: { include: ["scripts/perf/**/*.perf.ts"], environment: "node", pool: "forks", testTimeout: 900_000 },
});
