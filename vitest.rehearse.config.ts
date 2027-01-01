import { defineConfig } from "vitest/config";
import path from "node:path";

/** Runs scripts/rehearse/*.rehearse.ts (restore rehearsals on isolated copies; never a live library). */
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: { include: ["scripts/rehearse/**/*.rehearse.ts"], environment: "node", pool: "forks", testTimeout: 600_000 },
});
