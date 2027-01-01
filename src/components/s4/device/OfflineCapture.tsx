"use client";
import { useCallback, useEffect, useState } from "react";
import type { OfflineItem } from "@/lib/s4/device/sync";
import { enqueue, onQueue } from "@/lib/s4/device/client/queue";
import { offlineItems, patchOffline, posterBlob } from "@/lib/s4/device/client/library";
import { StarInput } from "@/components/StarInput";

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/**
 * Quick Capture that works offline, for titles you chose to keep on this device. Each tap queues
 * one small, non-destructive change; it's sent when you're back online (see Sync status).
 */
export function OfflineCapture({ compact = false }: { compact?: boolean }) {
  const [items, setItems] = useState<OfflineItem[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [rating, setRating] = useState<number | null>(null);
  const [minutes, setMinutes] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => void offlineItems().then(setItems).catch(() => setItems([])), []);
  useEffect(() => {
    load();
    return onQueue("change", load);
  }, [load]);

  const queued = (text: string) => setMsg(navigator.onLine ? `${text} Saved on this device (not yet on the server) — sending now…` : `${text} Saved on this device (not yet on the server). It will be sent when you're back online.`);
  // When it happened on this device: the server records this time, never an invented one.
  const at = () => new Date().toISOString();

  if (items === null) return <p className="hint">Loading offline titles…</p>;
  if (!items.length)
    return (
      <p className="hint">
        No titles are kept on this device yet. {compact ? "Choose some in Devices → Offline titles while you're online." : "Choose some below while you're online."}
      </p>
    );

  return (
    <div className="dv-capture">
      {msg && <p className="dv-msg" role="status">{msg}</p>}
      <ul className="dv-titles">
        {items.map((it) => (
          <li key={it.id} className="dv-title">
            <Artwork id={it.id} title={it.title} />
            <div className="dv-title-main">
              <strong>{it.title}</strong>
              <span className="hint">
                {it.total ? `${it.done}/${it.total} · ` : ""}
                {it.next ? `Next: ${it.next.label}` : it.type === "movie" ? "Film" : it.type}
              </span>
              <div className="dv-actions">
                {it.next?.kind === "episode" && (
                  <button type="button" className="btn small primary" onClick={async () => {
                    await enqueue("capture.nextEpisode", { mediaId: it.id, episodeId: it.next!.id, at: at() }, { label: `${it.title}: watched ${it.next!.label}`, baseVersion: it.version });
                    await patchOffline(it.id, { done: it.done + 1, next: null });
                    queued(`Marked ${it.next!.label} watched.`);
                  }}>Watched {it.next.label}</button>
                )}
                {it.next?.kind === "unit" && (
                  <button type="button" className="btn small primary" onClick={async () => {
                    await enqueue("capture.nextUnit", { mediaId: it.id, unitId: it.next!.id, at: at() }, { label: `${it.title}: read ${it.next!.label}`, baseVersion: it.version });
                    await patchOffline(it.id, { done: it.done + 1, next: null });
                    queued(`Marked ${it.next!.label} read.`);
                  }}>Read {it.next.label}</button>
                )}
                {it.type === "movie" && (
                  <button type="button" className="btn small primary" onClick={async () => {
                    await enqueue("capture.logMovie", { mediaId: it.id, watchedOn: today(), at: at() }, { label: `${it.title}: watched today` });
                    queued("Logged a watch today.");
                  }}>Watched today</button>
                )}
                <button type="button" className="btn small" aria-expanded={open === it.id} onClick={() => { setOpen(open === it.id ? null : it.id); setRating(it.rating); setNote(""); setMinutes(""); }}>More</button>
              </div>
              {open === it.id && (
                <div className="dv-more">
                  <StarInput value={rating} onChange={setRating} label={`Rating for ${it.title}`} />
                  <button type="button" className="btn small" disabled={rating == null || rating === it.rating} onClick={async () => {
                    await enqueue("capture.rate", { mediaId: it.id, rating }, { label: `${it.title}: rated ${rating}★`, baseVersion: it.version });
                    await patchOffline(it.id, { rating });
                    queued(`Rated ${rating}★.`);
                  }}>Save rating</button>
                  {it.type === "game" && (
                    <label className="field">
                      <span>Played (minutes)</span>
                      <span className="dv-inline">
                        <input className="input" inputMode="numeric" pattern="[0-9]*" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, "").slice(0, 4))} />
                        <button type="button" className="btn small" disabled={!Number(minutes)} onClick={async () => {
                          await enqueue("capture.session", { mediaId: it.id, op: "log", durationMin: Number(minutes), at: new Date(Date.now() - Number(minutes) * 60_000).toISOString() }, { label: `${it.title}: played ${minutes} min` });
                          queued(`Logged ${minutes} minutes.`);
                          setMinutes("");
                        }}>Log session</button>
                      </span>
                    </label>
                  )}
                  <label className="field">
                    <span>Note</span>
                    <textarea className="input" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
                  </label>
                  <button type="button" className="btn small" disabled={!note.trim()} onClick={async () => {
                    await enqueue("capture.note", { mediaId: it.id, text: note.trim(), at: at() }, { label: `${it.title}: note` });
                    setNote("");
                    queued("Note saved.");
                  }}>Save note</button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Artwork({ id, title }: { id: number; title: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    void posterBlob(id).then((b) => {
      if (b) setUrl((u = URL.createObjectURL(b)));
    });
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [id]);
  // eslint-disable-next-line @next/next/no-img-element
  return url ? <img className="dv-art" src={url} alt="" /> : <span className="dv-art dv-art-none" aria-hidden="true">{title.slice(0, 1)}</span>;
}
