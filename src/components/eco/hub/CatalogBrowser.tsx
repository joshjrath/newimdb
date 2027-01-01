"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import type { CatalogHit, CatalogKind, CatalogResult } from "@/lib/providers/catalog/core";
import { useToast } from "../../Toasts";
import { Poster } from "../../Poster";
import { CATALOG_KINDS } from "./logic";

const KIND_LABEL: Record<CatalogKind, string> = { game: "Games", book: "Books", manga: "Manga", comic: "Comics" };
export type ProviderReadiness = { name: string; kinds: string[]; attribution: { name: string; url: string }; missing: string | null };

const STATE_TEXT: Record<string, string> = { ok: "Live", needs_key: "Needs a key", unreachable: "Unreachable", rate_limited: "Rate limited" };

/**
 * Catalogue search for games, books, manga and comics. Every provider reports its own state.
 * Sample results are labelled and can't be added unless sample mode is on.
 */
export function CatalogBrowser({ kind: initial, initialQuery = "", providers, fixturesAddable, mode, onKind }: { kind: CatalogKind; initialQuery?: string; providers: ProviderReadiness[]; fixturesAddable: boolean; mode: "add" | "discover"; onKind?: (k: CatalogKind) => void }) {
  const router = useRouter();
  const toast = useToast();
  const [kind, setKind] = useState<CatalogKind>(initial);
  const [q, setQ] = useState(initialQuery);
  const [results, setResults] = useState<CatalogResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<Record<string, number>>({});
  const ready = providers.filter((p) => p.kinds.includes(kind));

  const search = async (e?: React.FormEvent, query = q) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const r = await api<{ results: CatalogResult[] }>(`/api/catalog/search?kind=${kind}&q=${encodeURIComponent(query.trim())}`);
      setResults(r.results);
    } catch (err) {
      setResults(null);
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };
  // A shared link (?q=…) runs its search once on arrival.
  useEffect(() => {
    if (initialQuery.trim()) void search(undefined, initialQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const add = async (hit: CatalogHit, status: "plan" | "watching" | "completed" = "plan") => {
    const key = `${hit.provider}:${hit.providerId}`;
    setAdding(key);
    try {
      const r = await api<{ id: number; created: boolean }>(`/api/catalog/add`, { body: { hit, status } });
      setAdded({ ...added, [key]: r.id });
      toast.push("ok", r.created ? `Added “${hit.title}” to your plans.` : `“${hit.title}” is already in your library.`);
      if (mode === "add") router.push(`/studio/${r.id}`);
      else router.refresh();
    } catch (err) {
      toast.push("error", `Not added: ${(err as Error).message}`);
    } finally {
      setAdding(null);
    }
  };

  return (
    <div className="catalog stack">
      {mode === "discover" && <div className="chips" role="radiogroup" aria-label="Kind">
        {CATALOG_KINDS.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} aria-pressed={kind === k} className="chip" onClick={() => { setKind(k); setResults(null); onKind?.(k); }}>
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>}
      <ul className="provider-states" aria-label="Catalogue providers">
        {ready.map((p) => {
          const res = results?.find((r) => r.provider === p.name);
          const state = res ? res.status.state : p.missing ? "needs_key" : "idle";
          const detail = res && res.status.state !== "ok" ? (res.status as { detail: string }).detail : p.missing && !res ? p.missing : null;
          return (
            <li key={p.name} className={`ps ps-${state}`}>
              <span className="dot" aria-hidden="true" />
              <a href={p.attribution.url} target="_blank" rel="noreferrer">{p.attribution.name}</a>
              <span className="hint">{state === "idle" ? "Ready" : state === "ok" && fixturesAddable ? "Sample data (not live)" : STATE_TEXT[state]}{detail ? ` · ${detail}` : ""}</span>
            </li>
          );
        })}
      </ul>
      <form className="toolbar" role="search" onSubmit={search}>
        <label className="grow">
          <span className="visually-hidden">Search {KIND_LABEL[kind].toLowerCase()}</span>
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${KIND_LABEL[kind].toLowerCase()} by title`} />
        </label>
        <button className="btn primary" disabled={loading || !q.trim()}>{loading ? "Searching…" : "Search"}</button>
      </form>
      <p className="hint">Only the words you type are sent to these providers.</p>
      {error && <div className="notice error" role="alert">{error}</div>}
      {results && results.every((r) => !r.hits.length) && (
        <p className="hint">
          {results.every((r) => r.status.state !== "ok") ? "No catalogue could be searched right now (see above)." : `No matches${results.some((r) => r.status.state !== "ok") ? " from the catalogues that answered" : ""}.`} {mode === "add" ? "You can add it by hand." : ""}
        </p>
      )}
      {results?.map((r) =>
        r.hits.length ? (
          <section key={r.provider} className="catalog-group" aria-label={`Results from ${r.attribution.name}`}>
            <h3>
              From <a href={r.attribution.url} target="_blank" rel="noreferrer">{r.attribution.name}</a>
              {r.hits.some((h) => h.origin === "cache") && r.fetchedAt && <span className="hint"> · cached {r.fetchedAt.slice(0, 10)}</span>}
            </h3>
            <div className="results catalog-results">
              {r.hits.map((h) => {
                const key = `${h.provider}:${h.providerId}`;
                const sample = h.origin === "fixture";
                const blocked = sample && !fixturesAddable;
                return (
                  <article key={key} className={`result cat-hit${sample ? " is-sample" : ""}`}>
                    <Poster url={h.posterUrl} title={h.title} />
                    <div className="stack" style={{ "--stack-gap": "4px" } as React.CSSProperties}>
                      {sample && <span className="sample-badge">Sample data (not live)</span>}
                      <strong className="display">{h.title}</strong>
                      {h.subtitle && <span className="hint">{h.subtitle}</span>}
                      <span className="hint">{[h.year, h.creators.slice(0, 2).map((c) => c.name).join(", "), h.platforms.slice(0, 4).join(" · "), h.totalChapters && `${h.totalChapters} ch.`, h.totalVolumes && `${h.totalVolumes} vol.`, h.pageCount && `${h.pageCount} pages`].filter(Boolean).join(" · ")}</span>
                      {h.overview && <p className="cat-overview">{h.overview.slice(0, 220)}{h.overview.length > 220 ? "…" : ""}</p>}
                      <div className="toolbar">
                        {added[key] ? (
                          <a className="btn small" href={`/studio/${added[key]}`}>Open</a>
                        ) : (
                          <button className="btn small primary" disabled={blocked || adding === key} title={blocked ? "Sample results can't be added to your library" : undefined} onClick={() => add(h)}>
                            {adding === key ? "Adding…" : blocked ? "Sample only" : "Add as plan"}
                          </button>
                        )}
                        {h.externalUrl && <a className="hint" href={h.externalUrl} target="_blank" rel="noreferrer">View on {r.attribution.name}</a>}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ) : null,
      )}
    </div>
  );
}
