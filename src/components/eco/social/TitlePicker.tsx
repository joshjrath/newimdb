"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { Poster } from "@/components/Poster";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";

export type PickedTitle = { id: number; title: string; year: number | null; type: MediaType; posterUrl: string | null };

/** Search your own library (any kind) and pick a title. Nothing outside your library is touched. */
export function TitlePicker({ onPick, exclude, label = "Add a title", placeholder = "Search your library" }: { onPick: (t: PickedTitle) => void; exclude?: Set<number>; label?: string; placeholder?: string }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PickedTitle[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const term = q.trim();
    if (term.length < 2) return setHits([]);
    const ctl = new AbortController();
    timer.current = setTimeout(() => {
      api<{ items: PickedTitle[] }>(`/api/media?q=${encodeURIComponent(term)}&pageSize=8&sort=title`, { signal: ctl.signal }).then((r) => setHits(r.items), () => {});
    }, 220);
    return () => ctl.abort();
  }, [q]);
  const shown = hits.filter((h) => !exclude?.has(h.id));
  return (
    <div className="tpick">
      <label className="field">
        <span>{label}</span>
        <input className="input" type="search" value={q} placeholder={placeholder} onChange={(e) => setQ(e.target.value)} />
      </label>
      {shown.length > 0 && (
        <ul className="tpick-hits" role="listbox" aria-label="Matching titles">
          {shown.map((h) => (
            <li key={h.id}>
              <button
                type="button"
                className="tpick-hit"
                onClick={() => {
                  onPick(h);
                  setQ("");
                  setHits([]);
                }}
              >
                <Poster url={h.posterUrl} title={h.title} />
                <span>
                  <b>{h.title}</b>
                  <small>
                    {TYPE_LABEL[h.type]}
                    {h.year ? ` · ${h.year}` : ""}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {q.trim().length >= 2 && shown.length === 0 && <p className="hint">No matching titles in your library.</p>}
    </div>
  );
}
