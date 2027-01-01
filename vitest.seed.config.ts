import { defineConfig } from "vitest/config";
import path from "node:path";

/** Runs scripts/demo/*.seed.ts (fictional demo data for previews and screenshots only). */
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: { include: ["scripts/demo/**/*.seed.ts"], environment: "node", pool: "forks" },
});
