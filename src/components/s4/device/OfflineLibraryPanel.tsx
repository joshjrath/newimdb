"use client";
import { useCallback, useEffect, useState } from "react";
import type { OfflineItem } from "@/lib/s4/device/sync";
import { clearOfflineLibrary, keepOffline, offlineBytes, offlineItems, removeOffline } from "@/lib/s4/device/client/library";

const fmt = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

/** Choose which titles this device keeps offline (minimal fields only), see the space used, clear it. */
export function OfflineLibraryPanel({ candidates }: { candidates: { id: number; title: string; type: string }[] }) {
  const [items, setItems] = useState<OfflineItem[]>([]);
  const [bytes, setBytes] = useState(0);
  const [quota, setQuota] = useState<{ usage: number; quota: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    setItems(await offlineItems().catch(() => []));
    setBytes(await offlineBytes().catch(() => 0));
    const est = await navigator.storage?.estimate?.().catch(() => null);
    if (est?.quota) setQuota({ usage: est.usage ?? 0, quota: est.quota });
  }, []);
  useEffect(() => void load(), [load]);
  const [optimistic, setOptimistic] = useState<Map<number, boolean>>(new Map());
  const kept = new Set(items.map((i) => i.id));
  const isKept = (id: number) => optimistic.get(id) ?? kept.has(id);
  const toggle = async (id: number, on: boolean) => {
    setOptimistic((m) => new Map(m).set(id, on));
    setBusy(true);
    setMsg(null);
    try {
      if (on) await keepOffline([id]);
      else await removeOffline(id);
    } catch (e) {
      setMsg((e as Error).message);
    }
    await load();
    setOptimistic((m) => {
      const n = new Map(m);
      n.delete(id);
      return n;
    });
    setBusy(false);
  };
  return (
    <section className="panel dv-lib" aria-labelledby="dv-lib-h">
      <h2 id="dv-lib-h">Offline titles</h2>
      <p className="hint">
        Only titles you tick are stored on this device, with just their title, artwork, rating and progress — enough to log your next episode, chapter or session offline.
        They're removed when you sign out. Pages, reviews and the rest of your library are never stored offline.
      </p>
      <p className="hint">On this device: {items.length} title{items.length === 1 ? "" : "s"} · {fmt(bytes)}{quota ? ` (browser storage used ${fmt(quota.usage)} of ${fmt(quota.quota)})` : ""}</p>
      {msg && <p className="dv-msg" role="alert">{msg}</p>}
      {candidates.length === 0 ? (
        <p className="hint">Nothing in progress right now. Titles you're watching, reading or playing appear here.</p>
      ) : (
        <ul className="dv-pick">
          {candidates.map((c) => (
            <li key={c.id}>
              <label className="dv-check">
                <input type="checkbox" checked={isKept(c.id)} disabled={busy} onChange={(e) => toggle(c.id, e.target.checked)} />
                <span>{c.title}</span>
                <span className="hint">{c.type}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {items.some((i) => !candidates.some((c) => c.id === i.id)) && (
        <p className="hint">Also kept: {items.filter((i) => !candidates.some((c) => c.id === i.id)).map((i) => i.title).join(", ")}</p>
      )}
      <div className="dv-actions">
        <button type="button" className="btn small" disabled={busy || !items.length} onClick={async () => { setBusy(true); await keepOffline(items.map((i) => i.id)).catch((e) => setMsg((e as Error).message)); setBusy(false); await load(); }}>Refresh now</button>
        <button type="button" className="btn small danger" disabled={busy || !items.length} onClick={async () => { if (confirm("Remove every offline title from this device? Your library isn't affected.")) { await clearOfflineLibrary(); await load(); } }}>Remove all from this device</button>
      </div>
    </section>
  );
}

/** A compact toggle for a title page: keep this title available offline on this device. */
export function KeepOfflineButton({ mediaId, title }: { mediaId: number; title: string }) {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => void offlineItems().then((xs) => setOn(xs.some((x) => x.id === mediaId))).catch(() => setOn(false)), [mediaId]);
  if (on === null) return null;
  return (
    <button type="button" className="btn small glass" aria-pressed={on} onClick={async () => {
      if (on) await removeOffline(mediaId);
      else await keepOffline([mediaId]).catch(() => {});
      setOn(!on);
    }} title={on ? `Remove ${title} from this device` : `Keep ${title} available offline on this device`}>{on ? "✓ Offline" : "Keep offline"}</button>
  );
}
