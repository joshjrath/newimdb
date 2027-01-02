import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db.ts";
import { sendToAll } from "../../s4/device/push.ts";
import type { Issue } from "./health.ts";
import { updateStatus } from "./status.ts";

/**
 * Tell you when backups need attention: a message in the in-app inbox (Studio → Backups explains it),
 * plus a push notification to your devices if you've set push up. Each problem is announced at most
 * once a day. Adds inbox rows only; never touches a record.
 */
export async function announce(issues: Issue[], o: { db?: DB; now?: Date; push?: typeof sendToAll } = {}): Promise<string[]> {
  const now = o.now ?? new Date();
  const day = now.toISOString().slice(0, 10);
  const fresh: Issue[] = [];
  updateStatus((s) => {
    s.alerted ??= {};
    for (const i of issues) if (s.alerted[i.key] !== day) {
      s.alerted[i.key] = day;
      fresh.push(i);
    }
    // a problem that went away may be announced again if it comes back
    for (const k of Object.keys(s.alerted)) if (!issues.some((i) => i.key === k)) delete s.alerted[k];
  });
  if (!fresh.length) return [];
  let db: DB | null = null;
  try {
    db = o.db ?? getDb();
    const ins = db.prepare(`INSERT OR IGNORE INTO notification (uid, category, dedup_key, title, body, href, sources, created_at) VALUES (?,?,?,?,?,?,?,?)`);
    for (const i of fresh)
      ins.run(crypto.randomUUID(), "backup", `backup:${i.key}:${day}`, i.level === "failing" ? "Backup problem" : "Backups need attention", i.text, "/studio/backups", "[]", nowIso());
  } catch (e) {
    console.error("[backup] couldn't add the inbox message:", (e as Error).message);
  }
  try {
    await (o.push ?? sendToAll)({ title: fresh.some((i) => i.level === "failing") ? "Backup problem" : "Backups need attention", body: fresh.map((i) => i.text).join(" "), href: "/studio/backups", tag: "backup" }, db ?? undefined);
  } catch (e) {
    console.error("[backup] couldn't send the push notification:", (e as Error).message);
  }
  return fresh.map((i) => i.key);
}
