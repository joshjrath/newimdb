/**
 * FICTIONAL anime/franchise demo data (for previews and screenshots only; every name is invented).
 *
 *   SEED_DB=/scratch/anime/watch.db SEED_CONFIRM_FICTIONAL=1 SEED_ANIME=1 npx vitest run -c vitest.seed.config.ts scripts/demo/anime.seed.ts
 *
 * Creates a NEW database file (refuses an existing one): a 1,100-episode series with sagas, arcs,
 * episode metadata, reviews and themes; its manga with chapter mappings; a franchise universe
 * with relations, characters (one not yet reached), a faction, releases and a small cached catalogue.
 */
import fs from "node:fs";
import { it } from "vitest";
import { openDatabase, setDbForTests } from "@/lib/db";
import { seedStarfall } from "./starfall";

const file = process.env.SEED_DB ?? "";
const enabled = process.env.SEED_ANIME === "1";

it.runIf(enabled)("seeds fictional anime data", () => {
  if (process.env.SEED_CONFIRM_FICTIONAL !== "1") throw new Error("Set SEED_CONFIRM_FICTIONAL=1: this writes fictional data only.");
  if (!file || fs.existsSync(file)) throw new Error("SEED_DB must be a NEW file path.");
  const db = openDatabase(file);
  setDbForTests(db);
  seedStarfall(db);
  db.close();
});
