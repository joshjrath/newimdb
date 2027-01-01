"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { isScreen, statusLabel, WATCH_STATUSES, type MediaType, type WatchStatus } from "@/lib/domain/types";
import { formatRating } from "@/lib/domain/rating";
import { StarInput } from "../StarInput";
import { useToast } from "../Toasts";

type Fields = { rating: number | null; status: WatchStatus | null; watchedOn: string | null; watchedIn: "theater" | "streaming" | null };

const MOVIE_STATUSES: WatchStatus[] = ["completed", "plan"];

/**
 * Rate, set status and (for films) the watch date and where, right on the title's page. Games,
 * books, manga and comics get a finish date instead; theater/streaming is for films only.
 * Every change shows at once, saves in the background, and can be undone from the toast.
 * The rating scale is the same half-star scale as everywhere else.
 */
export function QuickEdit({ id, type, version, initial }: { id: number; type: MediaType; version: number; initial: Fields }) {
  const [f, setF] = useState<Fields>(initial);
  const ver = useRef(version);
  const queue = useRef(Promise.resolve());
  const toast = useToast();
  const router = useRouter();

  const save = (patch: Partial<Fields>, label: string) => {
    const before = f;
    const undoPatch = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof Fields]])) as Partial<Fields>;
    setF((x) => ({ ...x, ...patch }));
    // One save at a time, in order, each with the latest version (so undo never conflicts).
    const send = (p: Partial<Fields>) =>
      (queue.current = queue.current.then(async () => {
        const r = await api<{ media: { version: number } }>(`/api/media/${id}`, { method: "PATCH", body: { version: ver.current, review: p } });
        ver.current = r.media.version;
      }));
    send(patch).then(
      () => {
        router.refresh();
        toast.push("ok", label, {
          label: "Undo",
          run: () => {
            setF((x) => ({ ...x, ...undoPatch }));
            send(undoPatch).then(
              () => router.refresh(),
              (e) => toast.push("error", `Couldn't undo: ${(e as Error).message}`),
            );
          },
        });
      },
      (e) => {
        setF((x) => ({ ...x, ...undoPatch }));
        queue.current = Promise.resolve();
        toast.push("error", `Not saved: ${(e as Error).message}`);
      },
    );
  };

  const statuses = type === "movie" ? MOVIE_STATUSES : [...WATCH_STATUSES];
  return (
    <div className="quick-edit" role="group" aria-label="Your rating and status">
      <div className="qe-field qe-rating">
        <span className="qe-label" id={`qe-r-${id}`}>Your rating</span>
        <StarInput value={f.rating} label="Your rating" onChange={(v) => save({ rating: v }, v == null ? "Rating cleared." : `Rated ${formatRating(v)}.`)} />
      </div>
      <label className="qe-field">
        <span className="qe-label">Status</span>
        <select value={f.status ?? ""} onChange={(e) => save({ status: (e.target.value || null) as WatchStatus | null }, `Status: ${e.target.value ? statusLabel(type, e.target.value as WatchStatus) : "none"}.`)}>
          <option value="">—</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {statusLabel(type, s)}
            </option>
          ))}
          {f.status && !statuses.includes(f.status) && <option value={f.status}>{statusLabel(type, f.status)}</option>}
        </select>
      </label>
      {!isScreen(type) && (
        <label className="qe-field">
          <span className="qe-label">Finished on</span>
          <input type="date" value={f.watchedOn ?? ""} max={new Date().toISOString().slice(0, 10)} onChange={(e) => save({ watchedOn: e.target.value || null }, e.target.value ? `Finished on ${e.target.value}.` : "Finish date cleared.")} />
        </label>
      )}
      {type === "movie" && (
        <>
          <label className="qe-field">
            <span className="qe-label">Watched on</span>
            <input type="date" value={f.watchedOn ?? ""} max={new Date().toISOString().slice(0, 10)} onChange={(e) => save({ watchedOn: e.target.value || null }, e.target.value ? `Watched on ${e.target.value}.` : "Watch date cleared.")} />
          </label>
          <div className="qe-field">
            <span className="qe-label">Where</span>
            <div className="qe-toggle" role="radiogroup" aria-label="Where you watched it">
              {(["theater", "streaming"] as const).map((w) => (
                <button key={w} type="button" role="radio" aria-checked={f.watchedIn === w} onClick={() => save({ watchedIn: f.watchedIn === w ? null : w }, f.watchedIn === w ? "Cleared where." : w === "theater" ? "Watched in a theater." : "Watched streaming.")}>
                  {w === "theater" ? "🎬 Theater" : "📺 Home"}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
