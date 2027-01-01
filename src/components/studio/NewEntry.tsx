"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { useToast } from "../Toasts";
import { Poster } from "../Poster";
import { defaultSegmentLabel, defaultStatus, MEDIA_TYPES, PROVIDER_ID_FIELD, TYPE_LABEL, typePluralLabel, type MediaType } from "@/lib/domain/types";
import type { ProviderDetails, SearchResult } from "@/lib/providers/types";
import { eco } from "@/lib/client/eco";
import { CatalogBrowser, type ProviderReadiness } from "../eco/hub/CatalogBrowser";
import type { CatalogKind } from "@/lib/providers/catalog/core";

const CATALOG_TYPES: MediaType[] = ["game", "book", "manga", "comic"];
const CREATOR_ROLE: Partial<Record<MediaType, string>> = { game: "developer", book: "author", manga: "author", comic: "writer" };

export function NewEntry({ initialType, providers, catalog = [], fixturesAddable = false }: { initialType: MediaType; providers: Partial<Record<MediaType, string[]>>; catalog?: ProviderReadiness[]; fixturesAddable?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [type, setType] = useState<MediaType>(initialType);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ProviderDetails | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dupId, setDupId] = useState<number | null>(null);
  const [manual, setManual] = useState({ title: "", year: "", posterUrl: "", seasons: "" });

  const noProvider = (providers[type] ?? []).length === 0;
  const isCatalog = CATALOG_TYPES.includes(type);
  const [extra, setExtra] = useState({ creator: "", pages: "", chapters: "", volumes: "", issues: "" });
  const pickType = (t: MediaType) => {
    setType(t);
    setResults(null);
    setDetails(null);
    setError(null);
    window.history.replaceState(null, "", `/studio/new?type=${t}`);
  };

  /** Games, books, manga and comics: create the title, then the work details you typed (nothing personal). */
  const createWork = async () => {
    setSaving(true);
    setDupId(null);
    try {
      const r = await api<{ media: { id: number } }>(`/api/media`, { body: { type, metadata: { title: manual.title.trim(), year: manual.year ? Number(manual.year) : null, posterUrl: manual.posterUrl.trim() || null }, review } });
      const id = r.media.id;
      const n = (v: string) => (v ? Number(v) : null);
      if (extra.creator.trim()) await eco("creators.set", { mediaId: id, creators: [{ name: extra.creator.trim(), role: CREATOR_ROLE[type] ?? "creator" }] });
      const patch = type === "book" ? { pageCount: n(extra.pages) } : type === "manga" ? { totalChapters: n(extra.chapters), totalVolumes: n(extra.volumes) } : type === "comic" ? { totalChapters: n(extra.issues) } : {};
      if (Object.values(patch).some((v) => v != null)) await eco("detail.set", { mediaId: id, patch });
      if (type === "manga" && n(extra.chapters)) await eco("units.range", { mediaId: id, kind: "chapter", from: 1, to: n(extra.chapters) });
      if (type === "comic" && n(extra.issues)) await eco("units.range", { mediaId: id, kind: "issue", from: 1, to: n(extra.issues) });
      toast.push("ok", "Added to your library.");
      router.push(`/studio/${id}`);
    } catch (err) {
      toast.push("error", `Not added: ${(err as Error).message}`);
      setSaving(false);
    }
  };

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    setSearching(true);
    setError(null);
    setDetails(null);
    try {
      const r = await api<{ results: SearchResult[]; provider: string }>(`/api/metadata/search?type=${type}&q=${encodeURIComponent(q)}`);
      setResults(r.results);
    } catch (err) {
      setResults(null);
      setError((err as Error).message);
    } finally {
      setSearching(false);
    }
  };

  const pick = async (r: SearchResult) => {
    setPicked(`${r.provider}:${r.providerId}`);
    setLoadingDetails(true);
    setError(null);
    try {
      const d = await api<ProviderDetails>(`/api/metadata/details?type=${type}&provider=${r.provider}&id=${encodeURIComponent(r.providerId)}`);
      setDetails(d);
    } catch (err) {
      setError((err as Error).message);
      // Fall back to what the search gave us so the owner can still add it.
      setDetails({
        provider: r.provider,
        metadata: { title: r.title, year: r.year, posterUrl: r.posterUrl, overview: r.overview, [PROVIDER_ID_FIELD[r.provider]]: Number(r.providerId) },
        segments: [],
        warnings: ["Only basic details were available. Add seasons in Studio."],
      });
    } finally {
      setLoadingDetails(false);
    }
  };

  const create = async (body: unknown, allowDuplicate = false) => {
    setSaving(true);
    setDupId(null);
    try {
      const r = await api<{ media: { id: number } }>(`/api/media${allowDuplicate ? "?allowDuplicate=1" : ""}`, { body });
      toast.push("ok", "Added to your library.");
      router.push(`/studio/${r.media.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.body.code === "duplicate") setDupId(Number(err.body.existingId));
      else toast.push("error", `Not added: ${(err as Error).message}`);
      setSaving(false);
    }
  };

  const review = { status: defaultStatus(type), visibility: "private" };
  const fromDetails = () => details && { type, metadata: details.metadata, review, segments: details.segments };

  const fromManual = () => {
    const counts = manual.seasons.split(/[,\s]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 0);
    return {
      type,
      metadata: { title: manual.title.trim(), year: manual.year ? Number(manual.year) : null, posterUrl: manual.posterUrl.trim() || null },
      review,
      segments: type === "movie" ? [] : counts.map((n, i) => ({ kind: "season", label: defaultSegmentLabel("season", { season: i + 1 }), seasonNumber: i + 1, courNumber: null, episodeCount: n })),
    };
  };

  return (
    <div className="studio-grid two">
      <div className="stack loose">
        <div className="chips" role="radiogroup" aria-label="Type">
          {MEDIA_TYPES.map((t) => (
            <button key={t} type="button" role="radio" aria-checked={type === t} aria-pressed={type === t} className="chip" onClick={() => pickType(t)}>
              {TYPE_LABEL[t]}
            </button>
          ))}
        </div>

        {isCatalog ? (
          <CatalogBrowser key={type} kind={type as CatalogKind} providers={catalog} fixturesAddable={fixturesAddable} mode="add" onKind={(k) => pickType(k)} />
        ) : (<>
        <form className="toolbar" onSubmit={search} role="search">
          <label className="grow">
            <span className="visually-hidden">Title</span>
            <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${typePluralLabel(type).toLowerCase()} by title`} disabled={noProvider} />
          </label>
          <button className="btn primary" disabled={searching || noProvider}>{searching ? "Searching…" : "Search"}</button>
        </form>
        {noProvider && type === "movie" && <div className="notice">Movie search needs a TMDB key on the server (TMDB_READ_TOKEN). You can still add movies by hand on the right.</div>}
        {error && <div className="notice error" role="alert">{error}</div>}

        {results && (results.length ? (
          <div className="results" aria-label="Search results">
            {results.map((r) => (
              <button key={`${r.provider}:${r.providerId}`} type="button" className="result" aria-pressed={picked === `${r.provider}:${r.providerId}`} onClick={() => pick(r)}>
                <Poster url={r.posterUrl} title={r.title} />
                <span className="stack" style={{ "--stack-gap": "4px" } as React.CSSProperties}>
                  <strong className="display">{r.title}</strong>
                  <span className="hint">{[r.year, r.note].filter(Boolean).join(" · ")}</span>
                  {r.originalTitle && <span className="hint">{r.originalTitle}</span>}
                  <span className="src">from {r.provider}</span>
                </span>
              </button>
            ))}
          </div>
        ) : <p className="hint">No matches. Try another spelling, or add it by hand.</p>)}

        {loadingDetails && <p className="hint">Loading details and episodes…</p>}
        {details && !loadingDetails && (
          <div className="panel">
            <header><h2>{details.metadata.title}</h2><span className="hint">from {details.provider}</span></header>
            {details.warnings.map((w) => <div key={w} className="notice warn">{w}</div>)}
            {details.segments.length > 0 && (
              <p className="hint">
                {details.segments.length} {details.segments.length === 1 ? "segment" : "segments"}:{" "}
                {details.segments.map((s) => `${s.label} (${s.episodeCount})`).join(", ")}. You can rename, split into cours, reorder or add OVAs and specials after adding.
              </p>
            )}
            {dupId && (
              <div className="notice warn">
                This is already in your library. <a href={`/studio/${dupId}`}>Open the existing entry</a> or{" "}
                <button className="btn small" onClick={() => create(fromDetails(), true)}>add a second copy</button>
              </div>
            )}
            <div><button className="btn primary" disabled={saving} onClick={() => create(fromDetails())}>{saving ? "Adding…" : "Add to library"}</button></div>
          </div>
        )}
        </>)}
      </div>

      <form
        className="panel"
        onSubmit={(e) => {
          e.preventDefault();
          if (!manual.title.trim()) return;
          if (isCatalog) createWork();
          else create(fromManual());
        }}
      >
        <header><h2>Add by hand</h2><span className="hint">{TYPE_LABEL[type]}</span></header>
        <label className="field"><span>Title</span><input className="input" required value={manual.title} onChange={(e) => setManual({ ...manual, title: e.target.value })} /></label>
        <label className="field"><span>Year</span><input className="input" inputMode="numeric" pattern="\d{4}" value={manual.year} onChange={(e) => setManual({ ...manual, year: e.target.value })} /></label>
        <label className="field"><span>Poster image URL</span><input className="input" type="url" value={manual.posterUrl} onChange={(e) => setManual({ ...manual, posterUrl: e.target.value })} /><span className="hint">Or upload one after adding.</span></label>
        {isCatalog && (
          <label className="field">
            <span>{type === "game" ? "Developer" : type === "comic" ? "Writer" : "Author"}</span>
            <input className="input" value={extra.creator} maxLength={200} onChange={(e) => setExtra({ ...extra, creator: e.target.value })} />
          </label>
        )}
        {type === "book" && <label className="field"><span>Pages</span><input className="input" type="number" min={1} value={extra.pages} onChange={(e) => setExtra({ ...extra, pages: e.target.value })} /><span className="hint">Editions (paperback, audiobook…) can be added on the title page.</span></label>}
        {type === "manga" && (
          <div className="field-row">
            <label className="field"><span>Chapters</span><input className="input" type="number" min={0} max={3000} value={extra.chapters} onChange={(e) => setExtra({ ...extra, chapters: e.target.value })} /></label>
            <label className="field"><span>Volumes</span><input className="input" type="number" min={0} value={extra.volumes} onChange={(e) => setExtra({ ...extra, volumes: e.target.value })} /></label>
          </div>
        )}
        {type === "comic" && <label className="field"><span>Issues</span><input className="input" type="number" min={0} max={3000} value={extra.issues} onChange={(e) => setExtra({ ...extra, issues: e.target.value })} /><span className="hint">Creates unread issues #1 onwards. Continuities and collected editions go on the title page.</span></label>}
        {isCatalog && <p className="hint">Added as a plan. No rating, dates or progress are filled in for you.</p>}
        {!isCatalog && type !== "movie" && (
          <label className="field">
            <span>Episodes per season</span>
            <input className="input" placeholder="e.g. 10, 10, 8" value={manual.seasons} onChange={(e) => setManual({ ...manual, seasons: e.target.value })} />
            <span className="hint">Cours, OVAs, movies and specials can be added after.</span>
          </label>
        )}
        <div><button className="btn" disabled={saving || !manual.title.trim()}>Add</button></div>
      </form>
    </div>
  );
}
