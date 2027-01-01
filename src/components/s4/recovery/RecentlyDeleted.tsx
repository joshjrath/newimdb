"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { DeletedEntry, RestorePreview } from "@/lib/repo/eco/recovery";

const TABLE_WORD: Record<string, string> = {
  list: "collection", list_item: "collection entry", character: "character", character_role: "character appearance", franchise: "franchise", franchise_member: "franchise entry",
  run: "playthrough", activity_session: "session", reading_unit: "chapter/volume", reading_mark: "reading mark", ranking_board: "ranking", board_entry: "ranking entry", board_top: "ranking entry", board_tier: "tier entry",
  service: "service", media_access: "access record", space: "shared space", space_item: "shared-space title", watch_log: "rewatch", release_event: "release date", together_slot: "free time", currency_rate: "exchange rate", rating_criterion: "criterion", criterion_score: "criterion score",
};
const word = (t: string) => TABLE_WORD[t] ?? t.replace(/_/g, " ");
const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const daysLeft = (iso: string) => Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000));

export function RecentlyDeleted({ initial }: { initial: { items: DeletedEntry[]; total: number; retentionDays: number } }) {
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState(initial.items);
  const [total, setTotal] = useState(initial.total);
  const [preview, setPreview] = useState<Record<string, RestorePreview | "loading">>({});
  const [busy, setBusy] = useState<string | null>(null);

  const check = async (token: string) => {
    setPreview((p) => ({ ...p, [token]: "loading" }));
    try {
      const r = await eco<RestorePreview>("recovery.preview", { token });
      setPreview((p) => ({ ...p, [token]: r }));
    } catch (e) {
      setPreview((p) => ({ ...p, [token]: { ok: false, conflict: (e as Error).message } }));
    }
  };
  const restore = async (e: DeletedEntry) => {
    setBusy(e.token);
    try {
      const r = await eco<{ restored: number; relinked: number; alreadyRestored: boolean }>("recovery.restore", { token: e.token });
      toast.push("ok", r.alreadyRestored ? "Already restored." : `Restored ${e.name ? `“${e.name}”` : e.label} (${r.restored} record${r.restored === 1 ? "" : "s"}${r.relinked ? `, ${r.relinked} link${r.relinked === 1 ? "" : "s"} re-pointed` : ""}).`);
      setItems((l) => l.filter((x) => x.token !== e.token));
      setTotal((t) => t - 1);
      router.refresh();
    } catch (err) {
      setPreview((p) => ({ ...p, [e.token]: { ok: false, conflict: (err as Error).message } }));
      toast.push("error", (err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const more = async () => {
    const r = await eco<{ items: DeletedEntry[]; total: number }>("recovery.list", { offset: items.length });
    setItems((l) => [...l, ...r.items.filter((x) => !l.some((y) => y.token === x.token))]);
    setTotal(r.total);
  };

  if (!items.length)
    return (
      <section className="panel recovery-empty">
        <p>Nothing deleted in the last {initial.retentionDays} days.</p>
        <p className="hint">When you delete a collection, character, playthrough, service or similar, it appears here and can be put back for {initial.retentionDays} days. Full backups include this history.</p>
      </section>
    );

  return (
    <section className="panel recovery" aria-label="Recently deleted items">
      <p className="hint">{total} recoverable item{total === 1 ? "" : "s"} · kept for {initial.retentionDays} days, then cleared automatically when something else is deleted.</p>
      <ul className="recovery-list">
        {items.map((e) => {
          const pv = preview[e.token];
          return (
            <li key={e.token} className="recovery-item">
              <div className="recovery-main">
                <b>{e.name ?? e.label}</b>
                <span className="hint">
                  {word(e.entity ?? e.label)} · deleted {fmt(e.deletedAt)} · {daysLeft(e.expiresAt)} day{daysLeft(e.expiresAt) === 1 ? "" : "s"} left
                </span>
                {e.contents.length > 1 && (
                  <span className="hint">Comes back with: {e.contents.filter((c, i) => i > 0 || c.count > 1).map((c) => `${c.count} ${word(c.table)}${c.count === 1 ? "" : "s"}`).join(", ")}{e.links ? ` · ${e.links} link${e.links === 1 ? "" : "s"} re-pointed if still empty` : ""}</span>
                )}
                {pv && pv !== "loading" && (pv.ok
                  ? <span className="recovery-ok">Ready: {pv.restored} record{pv.restored === 1 ? "" : "s"} will come back unchanged.</span>
                  : <span className="recovery-conflict" role="alert">Conflict: {pv.conflict}</span>)}
              </div>
              <div className="recovery-actions">
                <button className="btn small ghost" disabled={pv === "loading"} onClick={() => check(e.token)}>{pv === "loading" ? "Checking…" : "Check"}</button>
                <button className="btn small" disabled={busy === e.token || (pv !== undefined && pv !== "loading" && !pv.ok)} onClick={() => restore(e)}>{busy === e.token ? "Restoring…" : "Restore"}</button>
              </div>
            </li>
          );
        })}
      </ul>
      {items.length < total && <button className="btn ghost" onClick={more}>Show more</button>}
    </section>
  );
}
