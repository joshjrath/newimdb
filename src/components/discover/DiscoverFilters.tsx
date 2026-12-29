"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

const FORMATS = [["", "Any format"], ["TV", "TV"], ["MOVIE", "Films"], ["ONA", "Web"], ["TV_SHORT", "Shorts"], ["OVA", "OVA"]] as const;
const SORTS = [["match", "✦ Best for you"], ["score", "Highest rated"], ["popular", "Most popular"], ["new", "Newest"]] as const;

/** The directory's filters, kept in the address so a view can be bookmarked. */
export function DiscoverFilters({ genres, tags }: { genres: string[]; tags: string[] }) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const [q, setQ] = useState(sp.get("q") ?? "");
  useEffect(() => setQ(sp.get("q") ?? ""), [sp]);
  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(sp.toString());
    next.delete("page");
    for (const [k, v] of Object.entries(patch)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(`${path}?${next}`, { scroll: false });
  };
  const thisYear = new Date().getFullYear();
  return (
    <div className="filters stack tight db-filters">
      <form className="toolbar" role="search" onSubmit={(e) => (e.preventDefault(), set({ q: q.trim() || null }))}>
        <label className="grow">
          <span className="visually-hidden">Search anime</span>
          <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search every anime" />
        </label>
        <button className="btn" type="submit">Search</button>
      </form>
      <div className="chips">
        {SORTS.map(([k, l]) => (
          <button key={k} type="button" className="chip" aria-pressed={(sp.get("sort") ?? "match") === k} onClick={() => set({ sort: k === "match" ? null : k })}>{l}</button>
        ))}
      </div>
      <div className="db-selects">
        <select className="input" value={sp.get("genre") ?? ""} onChange={(e) => set({ genre: e.target.value || null })} aria-label="Genre">
          <option value="">Any genre</option>
          {genres.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
        <select className="input" value={sp.get("tag") ?? ""} onChange={(e) => set({ tag: e.target.value || null })} aria-label="Theme">
          <option value="">Any theme</option>
          {tags.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select className="input" value={sp.get("format") ?? ""} onChange={(e) => set({ format: e.target.value || null })} aria-label="Format">
          {FORMATS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select className="input" value={sp.get("from") ?? ""} onChange={(e) => set({ from: e.target.value || null })} aria-label="From year">
          <option value="">Any year</option>
          {[thisYear, thisYear - 2, thisYear - 5, 2015, 2010, 2000, 1990].map((y) => <option key={y} value={y}>{y} or later</option>)}
        </select>
        <label className="db-check"><input type="checkbox" checked={sp.get("mine") === "hide"} onChange={(e) => set({ mine: e.target.checked ? "hide" : null })} /> Hide ones in my list</label>
        <label className="db-check"><input type="checkbox" checked={sp.get("parts") === "all"} onChange={(e) => set({ parts: e.target.checked ? "all" : null })} /> Include later seasons</label>
      </div>
    </div>
  );
}
