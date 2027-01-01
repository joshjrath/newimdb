"use client";
import { useEffect, useId, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import type { SearchHit } from "@/lib/s4/contracts";
import type { SearchResult } from "@/lib/s4/search";

/**
 * Pick a title (or other record) by typing. Uses the global search index, so results are already
 * spoiler-checked on the server. Keyboard: ↑/↓ to move, Enter to pick, Esc to close.
 */
export function SubjectPicker({ kinds, label, placeholder, onPick }: { kinds: string[]; label: string; placeholder?: string; onPick: (h: SearchHit) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [at, setAt] = useState(0);
  const idp = useId();
  const seq = useRef(0);
  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    const n = ++seq.current;
    const t = setTimeout(async () => {
      try {
        const r = await eco<SearchResult>("search.query", { q, kinds, limit: 8 });
        if (n === seq.current) (setHits(r.hits), setAt(0));
      } catch { /* leave the last results */ }
    }, 160);
    return () => clearTimeout(t);
  }, [q, kinds]);
  const pick = (h: SearchHit) => { onPick(h); setQ(""); setHits([]); };
  return (
    <div className="mv-picker">
      <label htmlFor={idp} className="mv-label">{label}</label>
      <input
        id={idp} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder ?? "Type to search…"} autoComplete="off"
        role="combobox" aria-expanded={hits.length > 0} aria-controls={`${idp}-l`} aria-activedescendant={hits.length ? `${idp}-${at}` : undefined}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") (e.preventDefault(), setAt((x) => Math.min(x + 1, hits.length - 1)));
          else if (e.key === "ArrowUp") (e.preventDefault(), setAt((x) => Math.max(x - 1, 0)));
          else if (e.key === "Enter" && hits[at]) (e.preventDefault(), pick(hits[at]));
          else if (e.key === "Escape") setHits([]);
        }}
      />
      {hits.length > 0 && (
        <ul id={`${idp}-l`} role="listbox" className="mv-picker-list">
          {hits.map((h, k) => (
            <li key={`${h.kind}:${h.id}`} id={`${idp}-${k}`} role="option" aria-selected={k === at} onMouseDown={(e) => (e.preventDefault(), pick(h))}>
              <span>{h.title}</span> <small>{h.subtitle}</small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
