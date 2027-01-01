"use client";
import Link from "next/link";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import type { AppSettings, SavedFilter } from "@/lib/repo/eco/prefs";

type Catalog = { name: string; kinds: readonly string[] | string[]; attribution: { name: string; url: string }; missing: string | null };

/** Spoilers and display, saved filters, and which catalogue sources are ready. */
export function DisplaySettings({ initial, filters: filters0, catalog, fixtures }: { initial: AppSettings; filters: SavedFilter[]; catalog: Catalog[]; fixtures: boolean }) {
  const [s, setS] = useState(initial);
  const [filters, setFilters] = useState(filters0);
  const { busy, run } = useAction();
  const toast = useToast();
  const set = async (patch: Partial<AppSettings>, msg: string) => {
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, s[k as keyof AppSettings]])) as Partial<AppSettings>;
    const r = await run(() => eco<AppSettings>("settings.set", patch));
    if (!r) return;
    setS(r);
    toast.push("ok", msg, { label: "Undo", run: async () => setS(await eco<AppSettings>("settings.set", before)) });
  };
  const removeFilter = async (f: SavedFilter) => {
    const r = await run(() => eco("filter.delete", { id: f.id }));
    if (r === undefined) return;
    setFilters((x) => x.filter((y) => y.id !== f.id));
    toast.push("ok", `Deleted the filter “${f.name}”.`, { label: "Undo", run: async () => setFilters(await eco<SavedFilter[]>("filter.save", { name: f.name, scope: f.scope, query: f.query })) });
  };
  const rename = async (f: SavedFilter) => {
    const name = window.prompt("Rename filter", f.name)?.trim();
    if (!name || name === f.name) return;
    const r = await run(() => eco<SavedFilter[]>("filter.save", { id: f.id, name, scope: f.scope, query: f.query }));
    if (r) setFilters((x) => x.map((y) => (y.id === f.id ? { ...y, name } : y)));
  };
  return (
    <>
      <section className="panel stack" aria-labelledby="disp-h">
        <h2 id="disp-h" className="panel-title">Spoilers &amp; display</h2>
        <label className="check">
          <input type="checkbox" checked={s.spoilerShield} disabled={busy} onChange={(e) => set({ spoilerShield: e.target.checked }, e.target.checked ? "Spoiler shield on." : "Spoiler shield off.")} />
          <span>
            <b>Spoiler shield</b>
            <small className="hint"> Hide characters, episode titles, milestones and arcs beyond where you&apos;ve got to.</small>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.blurSynopses} disabled={busy} onChange={(e) => set({ blurSynopses: e.target.checked }, e.target.checked ? "Synopses of unwatched and unread parts will be blurred." : "Synopses shown.")} />
          <span>
            <b>Blur synopses</b>
            <small className="hint"> Blur the summaries of episodes and chapters you haven&apos;t reached (tap to reveal).</small>
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={s.reducedMotion} disabled={busy} onChange={(e) => set({ reducedMotion: e.target.checked }, "Saved.")} />
          <span>
            <b>Reduce motion</b>
            <small className="hint"> Fewer animations, even if your device doesn&apos;t ask for it.</small>
          </span>
        </label>
        <div className="form-grid">
          <label className="field">
            <span>Week starts on</span>
            <select className="select" value={s.weekStart} disabled={busy} onChange={(e) => set({ weekStart: e.target.value as "mon" | "sun" }, "Saved.")}>
              <option value="mon">Monday</option>
              <option value="sun">Sunday</option>
            </select>
          </label>
          <label className="field">
            <span>Time zone</span>
            <input
              className="input"
              defaultValue={s.timeZone}
              maxLength={64}
              list="tz-list"
              placeholder="Server time zone (e.g. Europe/London)"
              aria-describedby="tz-hint"
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== s.timeZone) set({ timeZone: v }, v ? `Time zone set to ${v}.` : "Using the server's time zone.");
              }}
            />
            <datalist id="tz-list">
              {(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []).map((z) => <option key={z} value={z} />)}
            </datalist>
            <small id="tz-hint" className="hint">Which day an episode or session counts on, for Insights, streaks and goals. Dates you typed stay as typed.</small>
          </label>
          <label className="field">
            <span>Region for availability</span>
            <input
              className="input"
              defaultValue={s.region}
              maxLength={10}
              placeholder="e.g. US, GB"
              onBlur={(e) => {
                const v = e.target.value.trim().toUpperCase();
                if (v !== s.region) set({ region: v }, v ? `Region set to ${v}.` : "Region cleared.");
              }}
            />
          </label>
        </div>
        <p className="hint">
          Rating criteria and their weights live in the <Link href="/studio/ratings">Rating Studio</Link>.
        </p>
      </section>

      <section className="panel stack" aria-labelledby="filters-h">
        <h2 id="filters-h" className="panel-title">Saved filters</h2>
        {filters.length === 0 ? (
          <p className="hint">None yet. Save one from the library&apos;s filter sheet.</p>
        ) : (
          <ul className="saved-filters">
            {filters.map((f) => (
              <li key={f.id}>
                <Link href={`/watch/all?${f.query.replace(/^\?/, "")}`}>{f.name}</Link>
                <small className="hint">{f.scope}</small>
                <button className="btn small ghost" disabled={busy} onClick={() => rename(f)}>Rename</button>
                <button className="btn small ghost" disabled={busy} onClick={() => removeFilter(f)} aria-label={`Delete filter ${f.name}`}>✕</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel stack" aria-labelledby="cat-h">
        <h2 id="cat-h" className="panel-title">Catalogue sources</h2>
        <p className="hint">Used to find games, books, manga and comics to add. Searches send only what you type; nothing from your library is sent.</p>
        {fixtures && <p className="notice">Test fixtures are switched on (CATALOG_FIXTURES). Fixture results are fictional and always labelled as such.</p>}
        <ul className="cat-status">
          {catalog.map((c) => (
            <li key={c.name}>
              <span className={`cat-dot ${c.missing ? "off" : "on"}`} aria-hidden="true" />
              <b>{c.attribution.name}</b>
              <small>{c.kinds.join(", ")}</small>
              <span className="hint">{c.missing ? `Not set up: needs ${c.missing}` : "Ready"}</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
