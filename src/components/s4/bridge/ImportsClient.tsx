"use client";

import { useCallback, useEffect, useState } from "react";
import { eco } from "@/lib/client/eco";
import { api } from "@/lib/client/api";
import { useToast } from "@/components/Toasts";
import { Sheet } from "@/components/ui/Sheet";

type Status = "live" | "mock" | "fixture" | "cached" | "unconfigured" | "unavailable" | "file";
interface Source { source: string; label: string; status: Status; detail: string; file: string; how: string; kinds: string }
type Field = "rating" | "status" | "watchedOn" | "review";
interface Row {
  n: number;
  item: { title: string; year: number | null; kind: string; externalId: string; fields: Record<string, unknown> };
  mediaId: number | null;
  mediaTitle: string | null;
  matchBy: string | null;
  unchanged: boolean;
  duplicateInBatch: boolean;
  conflicts: { field: Field; yours: unknown; incoming: unknown }[];
  fills: { field: Field; incoming: unknown }[];
  proposed: "create" | "link" | "skip";
  reason: string;
}
interface Batch { id: number; source: string; label: string; status: string; created_at: string; applied_at: string | null; rolled_back_at: string | null; counts: Record<string, number>; source_status?: string }
type Filter = "all" | "create" | "link" | "skip" | "conflicts" | "review";

const FIELD_LABEL: Record<Field, string> = { rating: "Rating", status: "Status", watchedOn: "Date", review: "Review" };
const show = (f: Field, v: unknown) => (v == null || v === "" ? "—" : f === "rating" ? `${v}★` : f === "review" ? `“${String(v).slice(0, 60)}${String(v).length > 60 ? "…" : ""}”` : String(v));
/** Provenance labels (Sprint 05 §1.5): live, file, mock and fixture are always told apart. */
const STATUS_TEXT: Record<Status, string> = { live: "Live (fetched from the service)", mock: "Mock (synthetic data)", fixture: "Fixture (test data)", cached: "Cached", unconfigured: "Not configured", unavailable: "Unavailable", file: "File (your own export)" };
const SOURCE_TEXT: Partial<Record<Status, string>> = { live: "Live available", file: "File import" };

export function ImportsClient({ sources, initialBatches }: { sources: Source[]; initialBatches: Batch[] }) {
  const { push } = useToast();
  const [batches, setBatches] = useState(initialBatches);
  const [source, setSource] = useState(sources[0]?.source ?? "letterboxd");
  const [busy, setBusy] = useState(false);
  const [prov, setProv] = useState<"file" | "fixture" | "mock">("file");
  const [active, setActive] = useState<number | null>(null);
  const [page, setPage] = useState<{ total: number; page: number; pageSize: number; items: Row[]; batch: { status: string; summary: { counts: Record<string, number>; sourceStatus: string; warnings: string[] } } } | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [pageNo, setPageNo] = useState(1);
  const [decisions, setDecisions] = useState<Record<number, { action: "create" | "link" | "skip"; fill: Field[] }>>({});
  const [confirm, setConfirm] = useState<null | "apply" | { rollback: number }>(null);
  const src = sources.find((s) => s.source === source);

  const refresh = useCallback(async () => setBatches(await eco<Batch[]>("import.list", {})), []);
  const load = useCallback(async (id: number, f: Filter, p: number) => {
    setPage(await eco("import.page", { batchId: id, filter: f, page: p }));
  }, []);
  useEffect(() => {
    if (active) load(active, filter, pageNo).catch((e) => push("error", (e as Error).message));
  }, [active, filter, pageNo, load, push]);

  async function onFile(file: File) {
    if (file.size > 25_000_000) return push("error", "That file is over 25 MB. Split it and import in parts.");
    setBusy(true);
    try {
      const text = await file.text();
      const r = await eco<{ batchId: number; counts: Record<string, number> }>("import.preview", { source, text, fileName: file.name, provenance: prov });
      setDecisions({});
      setFilter("all");
      setPageNo(1);
      setActive(r.batchId);
      push("info", `Preview ready: ${r.counts.total} entries. Nothing in your library has changed yet.`);
      refresh();
    } catch (e) {
      push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function steamLive() {
    setBusy(true);
    try {
      const r = await api<{ result: { batchId: number } }>("/api/bridge/owner", { body: { action: "steam.live" } });
      setDecisions({});
      setActive(r.result.batchId);
      refresh();
    } catch (e) {
      push("error", (e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const decisionOf = (r: Row) => decisions[r.n] ?? { action: r.proposed, fill: [] as Field[] };
  const setDecision = (r: Row, d: Partial<{ action: "create" | "link" | "skip"; fill: Field[] }>) => setDecisions((m) => ({ ...m, [r.n]: { ...decisionOf(r), ...d } }));

  async function apply() {
    if (!active) return;
    setBusy(true);
    try {
      const res = await eco<{ created: number; linked: number; filled: number; skipped: number }>("import.apply", { batchId: active, decisions: Object.entries(decisions).map(([n, d]) => ({ n: Number(n), action: d.action, fill: d.fill })) });
      push("ok", `Imported: ${res.created} new, ${res.linked} linked, ${res.filled} empty fields filled, ${res.skipped} skipped. You can roll this back.`);
      await load(active, filter, pageNo);
      refresh();
    } catch (e) {
      push("error", (e as Error).message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  async function rollback(id: number) {
    setBusy(true);
    try {
      const r = await eco<{ removed: number; restored: number; alreadyRolledBack: boolean }>("import.rollback", { batchId: id });
      push("ok", r.alreadyRolledBack ? "Already rolled back." : `Rolled back: ${r.removed} titles removed, ${r.restored} records restored exactly.`);
      refresh();
      if (active === id) load(id, filter, pageNo);
    } catch (e) {
      push("error", (e as Error).message);
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }
  async function discard(id: number) {
    try {
      await eco("import.discard", { batchId: id });
      if (active === id) {
        setActive(null);
        setPage(null);
      }
      refresh();
    } catch (e) {
      push("error", (e as Error).message);
    }
  }

  const counts = page?.batch.summary.counts;
  const isPreview = page?.batch.status === "preview";
  return (
    <div className="bx-stack">
      <section className="panel" aria-labelledby="imp-src">
        <h2 id="imp-src">1 · Choose a source</h2>
        <p className="hint">Only official exports and files you supply. No passwords, no scraping. Every import is a dry run first.</p>
        <div className="bx-sources" role="radiogroup" aria-label="Import source">
          {sources.map((s) => (
            <button key={s.source} type="button" role="radio" aria-checked={s.source === source} className={`bx-source${s.source === source ? " on" : ""}`} onClick={() => setSource(s.source)}>
              <strong>{s.label}</strong>
              <span className="hint">{s.kinds}</span>
              <span className={`bx-status s-${s.status}`}>{SOURCE_TEXT[s.status] ?? STATUS_TEXT[s.status]}</span>
            </button>
          ))}
        </div>
        {src && (
          <div className="bx-how">
            <p><strong>{src.label}: {src.file}.</strong> {src.how}</p>
            <p className="hint">{src.detail}</p>
            <div className="bx-row">
              <label className="btn primary bx-file">
                {busy ? "Reading…" : `Upload ${src.file}`}
                <input type="file" accept=".csv,.json,.xml,.txt" disabled={busy} onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
              </label>
              <label className="field bx-prov-pick"><span>This file is</span>
                <select className="select" value={prov} onChange={(e) => setProv(e.target.value as typeof prov)}>
                  <option value="file">My own export</option>
                  <option value="fixture">A test fixture</option>
                  <option value="mock">Mock / sample data</option>
                </select>
              </label>
              {src.source === "steam" && src.status === "live" && (
                <button type="button" className="btn" disabled={busy} onClick={steamLive}>Fetch from Steam (live)</button>
              )}
            </div>
          </div>
        )}
      </section>

      {page && counts && (
        <section className="panel" aria-labelledby="imp-prev">
          <div className="bx-row bx-between">
            <h2 id="imp-prev">2 · {isPreview ? "Review the preview" : `Batch ${page.batch.status.replace("_", " ")}`}</h2>
            <span className={`bx-status s-${page.batch.summary.sourceStatus}`}>{STATUS_TEXT[page.batch.summary.sourceStatus as Status] ?? page.batch.summary.sourceStatus}</span>
          </div>
          <p className="hint">Your ratings, reviews, statuses, dates and progress are never overwritten. Where you already have a value, yours is kept and the export&apos;s value is stored only as a reference. Empty fields are filled only where you tick them.</p>
          <div className="chips bx-filters" role="tablist" aria-label="Filter rows">
            {(["all", "create", "link", "skip", "conflicts", "review"] as Filter[]).map((f) => (
              <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => { setFilter(f); setPageNo(1); }}>
                {f === "all" ? `All ${counts.total}` : f === "create" ? `New ${counts.create}` : f === "link" ? `Matched ${counts.link}` : f === "skip" ? `Skipped ${counts.skip}` : f === "conflicts" ? `Differences ${counts.conflicts}` : `Needs you ${counts.review}`}
              </button>
            ))}
          </div>
          {page.batch.summary.warnings.map((w) => <p key={w} className="hint">{w}</p>)}
          <ul className="bx-rows">
            {page.items.map((r) => {
              const d = decisionOf(r);
              return (
                <li key={r.n} className="bx-item">
                  <div className="bx-item-head">
                    <div>
                      <strong>{r.item.title}</strong> {r.item.year ? <span className="hint">({r.item.year})</span> : null} <span className="badge">{r.item.kind}</span>
                      <div className="hint">{r.mediaTitle ? <>Your title: {r.mediaTitle} · matched by {r.matchBy?.replace("_", " ")}</> : r.reason}</div>
                      {r.mediaTitle && <div className="hint">{r.reason}</div>}
                    </div>
                    {isPreview ? (
                      <label className="field bx-decision">
                        <span>Action</span>
                        <select className="select" value={d.action} onChange={(e) => setDecision(r, { action: e.target.value as "create" | "link" | "skip" })} disabled={r.duplicateInBatch}>
                          <option value="skip">Skip</option>
                          <option value="create">Create new</option>
                          {r.mediaId && <option value="link">Link to your title</option>}
                        </select>
                      </label>
                    ) : (
                      <span className="badge">{r.proposed}</span>
                    )}
                  </div>
                  {r.conflicts.length > 0 && (
                    <ul className="bx-conflicts" aria-label="Differences (yours kept)">
                      {r.conflicts.map((c) => (
                        <li key={c.field}>
                          <span>{FIELD_LABEL[c.field]}</span> yours <strong>{show(c.field, c.yours)}</strong> · export {show(c.field, c.incoming)} — <em>yours kept</em>
                        </li>
                      ))}
                    </ul>
                  )}
                  {isPreview && d.action === "link" && r.fills.length > 0 && (
                    <fieldset className="bx-fills">
                      <legend className="hint">Fill empty fields on your title (optional)</legend>
                      {r.fills.map((f) => (
                        <label key={f.field} className="bx-check">
                          <input type="checkbox" checked={d.fill.includes(f.field)} onChange={(e) => setDecision(r, { fill: e.target.checked ? [...d.fill, f.field] : d.fill.filter((x) => x !== f.field) })} />
                          {FIELD_LABEL[f.field]}: {show(f.field, f.incoming)}
                        </label>
                      ))}
                    </fieldset>
                  )}
                  {r.item.fields.playtimeMin != null && <p className="hint">Platform playtime {Math.round(Number(r.item.fields.playtimeMin) / 6) / 10} h — kept as a reference, not added to your recorded time.</p>}
                  {r.item.fields.progress != null && <p className="hint">Source progress {String((r.item.fields.progress as { value: number }).value)} {(r.item.fields.progress as { unit: string }).unit}s — reference only; mark progress on the title page.</p>}
                </li>
              );
            })}
            {!page.items.length && <li className="hint">Nothing in this view.</li>}
          </ul>
          {page.total > page.pageSize && (
            <nav className="bx-row" aria-label="Pages">
              <button type="button" className="btn small" disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)}>Previous</button>
              <span className="hint">Page {pageNo} of {Math.ceil(page.total / page.pageSize)}</span>
              <button type="button" className="btn small" disabled={pageNo * page.pageSize >= page.total} onClick={() => setPageNo(pageNo + 1)}>Next</button>
            </nav>
          )}
          {isPreview && (
            <div className="bx-row">
              <button type="button" className="btn primary" disabled={busy} onClick={() => setConfirm("apply")}>Apply…</button>
              <button type="button" className="btn ghost" onClick={() => active && discard(active)}>Discard preview</button>
            </div>
          )}
        </section>
      )}

      <section className="panel" aria-labelledby="imp-hist">
        <h2 id="imp-hist">Import history</h2>
        {!batches.length ? (
          <p className="hint">No imports yet.</p>
        ) : (
          <ul className="bx-rows">
            {batches.map((b) => (
              <li key={b.id} className="bx-item bx-item-head">
                <div>
                  <strong>{b.label || b.source}</strong> <span className="badge">{b.status.replace("_", " ")}</span>
                  <div className="hint">
                    {b.source} · {new Date(b.created_at).toLocaleString()} · {b.counts.total ?? 0} entries{b.source_status ? ` · ${STATUS_TEXT[b.source_status as Status] ?? b.source_status}` : ""}
                  </div>
                </div>
                <div className="bx-row">
                  <button type="button" className="btn small" onClick={() => { setDecisions({}); setFilter("all"); setPageNo(1); setActive(b.id); if (sources.some((s) => s.source === b.source)) setSource(b.source); }}>Open</button>
                  {b.status === "applied" && <button type="button" className="btn small danger" onClick={() => setConfirm({ rollback: b.id })}>Roll back…</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Sheet open={confirm != null} onClose={() => setConfirm(null)} title={confirm === "apply" ? "Apply this import?" : "Roll back this import?"}>
        {confirm === "apply" ? (
          <div className="bx-stack">
            <p>New titles are created, matches are linked, and only the empty fields you ticked are filled. Nothing you entered yourself is changed. You can roll the whole batch back afterwards.</p>
            <div className="bx-row"><button type="button" className="btn primary" disabled={busy} onClick={apply}>Apply import</button><button type="button" className="btn ghost" onClick={() => setConfirm(null)}>Cancel</button></div>
          </div>
        ) : confirm ? (
          <div className="bx-stack">
            <p>Titles this import created are removed and filled fields return to empty, exactly as before. If you&apos;ve edited any of them since, nothing is rolled back and you&apos;ll be told which.</p>
            <div className="bx-row"><button type="button" className="btn danger" disabled={busy} onClick={() => rollback(confirm.rollback)}>Roll back</button><button type="button" className="btn ghost" onClick={() => setConfirm(null)}>Cancel</button></div>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
