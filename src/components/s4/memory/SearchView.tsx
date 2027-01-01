"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client/api";
import { posterSrc } from "@/lib/posterSrc";
import type { SearchResult } from "@/lib/s4/search";

const RECENTS = "specular.search.recents";
/** Recent searches live only in this browser (localStorage), never on the server. */
const readRecents = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENTS) ?? "[]"); } catch { return []; } };

export function SearchView({ initialQ, initialKinds, initial, labels }: { initialQ: string; initialKinds: string[]; initial: SearchResult | null; labels: Record<string, string> }) {
  const router = useRouter();
  const [q, setQ] = useState(initialQ);
  const [kinds, setKinds] = useState<string[]>(initialKinds);
  const [r, setR] = useState<SearchResult | null>(initial);
  const [at, setAt] = useState(-1);
  const [recents, setRecents] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => setRecents(readRecents()), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") (e.preventDefault(), input.current?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(async () => {
      const params = new URLSearchParams({ q, ...(kinds.length ? { kinds: kinds.join(",") } : {}) });
      window.history.replaceState(null, "", `/search?${params}`);
      if (q.trim().length < 2) return setR(null);
      try {
        const res = await api<SearchResult>(`/api/search?${params}&limit=60`);
        if (n === seq.current) (setR(res), setAt(-1));
      } catch { /* keep results */ }
    }, 150);
    return () => clearTimeout(t);
  }, [q, kinds]);
  const remember = (s: string) => {
    if (s.trim().length < 2) return;
    const next = [s.trim(), ...readRecents().filter((x) => x !== s.trim())].slice(0, 8);
    localStorage.setItem(RECENTS, JSON.stringify(next));
    setRecents(next);
  };
  const open = (href: string | null | undefined) => { if (href) (remember(q), router.push(href)); };

  return (
    <div className="sr-page">
      <div className="sr-box">
        <input
          ref={input} type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search everything" placeholder="Titles, characters, episodes, moments, notes, memories…"
          aria-controls="sr-results" aria-activedescendant={at >= 0 ? `sr-${at}` : undefined}
          onKeyDown={(e) => {
            const n = r?.hits.length ?? 0;
            if (e.key === "ArrowDown") (e.preventDefault(), setAt((x) => Math.min(x + 1, n - 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setAt((x) => Math.max(x - 1, -1)));
            else if (e.key === "Enter" && r && at >= 0) (e.preventDefault(), open(r.hits[at].href));
            else if (e.key === "Enter") remember(q);
            else if (e.key === "Escape") setQ("");
          }}
        />
        <small className="sub">Press <kbd>/</kbd> to focus · <kbd>↑</kbd><kbd>↓</kbd> to move · <kbd>Enter</kbd> to open</small>
      </div>
      <div className="mo-kinds" role="group" aria-label="Filter by kind">
        <button className="chip" aria-pressed={!kinds.length} onClick={() => setKinds([])}>Everything</button>
        {Object.entries(labels).map(([k, l]) => (
          <button key={k} className="chip" aria-pressed={kinds.includes(k)} onClick={() => setKinds((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k]))}>
            {l}{r?.counts[k as keyof SearchResult["counts"]] ? <small> {r.counts[k as keyof SearchResult["counts"]]}</small> : null}
          </button>
        ))}
      </div>
      {!r && (
        <section className="panel">
          <h2>Recent searches</h2>
          {recents.length ? (
            <p className="mo-kinds">{recents.map((s) => <button key={s} className="chip" onClick={() => setQ(s)}>{s}</button>)} <button className="btn small ghost" onClick={() => (localStorage.removeItem(RECENTS), setRecents([]))}>Clear</button></p>
          ) : <p className="sub">Nothing yet. Recent searches are kept only in this browser.</p>}
        </section>
      )}
      {r && (
        <section aria-live="polite">
          <p className="sub">{r.hits.length ? `${r.hits.length}${r.hits.length >= 60 ? "+" : ""} results` : "No results"}{r.withheld ? ` · ${r.withheld} hidden by the Spoiler Shield` : ""} · {r.ms} ms</p>
          <ul id="sr-results" className="sr-list" role="listbox" aria-label="Results">
            {r.hits.map((h, k) => {
              const img = posterSrc(h.imageUrl);
              return (
                <li key={`${h.kind}:${h.subject}:${h.id}:${k}`} id={`sr-${k}`} role="option" aria-selected={k === at} className={k === at ? "active" : undefined}>
                  {h.href ? (
                    <Link href={h.href} onClick={() => remember(q)}>
                      {img ? <img src={img} alt="" loading="lazy" /> : <span className="sr-ico" aria-hidden>{(labels[h.kind] ?? h.kind).slice(0, 1)}</span>}
                      <span className="sr-text"><strong>{h.title}</strong><small>{labels[h.kind] ?? h.kind}{h.subtitle ? ` · ${h.subtitle}` : ""}</small>{h.snippet && <span className="sr-snip">{h.snippet}</span>}</span>
                    </Link>
                  ) : (
                    <span className="sr-text"><strong>{h.title}</strong><small>{labels[h.kind] ?? h.kind}</small></span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
