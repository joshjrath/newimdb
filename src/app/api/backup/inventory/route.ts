import { NextResponse } from "next/server";
import { ownerApi } from "@/lib/guard";
import path from "node:path";
import { getDb, dataDir } from "@/lib/db";
import { buildInventory } from "@/lib/backup/inventory";
import { checkDatabase } from "@/lib/backup/archive";
import { dataFreezeActive, FROZEN_AUTOMATIONS } from "@/lib/freeze";

export const dynamic = "force-dynamic";

/** Read-only inventory of the live database, its integrity, and whether the data freeze is on. */
export const GET = ownerApi(async () => {
  const db = getDb();
  const inventory = buildInventory(db, { uploadsDir: path.join(dataDir(), "uploads") }); // with SHA-256 of every referenced upload
  const checks = checkDatabase(db);
  return new NextResponse(JSON.stringify({ deployment: { commit: process.env.RAILWAY_GIT_COMMIT_SHA ?? null, branch: process.env.RAILWAY_GIT_BRANCH ?? null, service: process.env.RAILWAY_SERVICE_NAME ?? null }, freeze: { active: dataFreezeActive(), paused: FROZEN_AUTOMATIONS }, checks, inventory }, null, 2), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="watch-inventory-${inventory.generatedAt.slice(0, 10)}.json"` },
  });
});
