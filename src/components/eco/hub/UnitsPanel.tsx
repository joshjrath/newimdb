"use client";
import { useMemo, useState } from "react";
import type { MarkSnapshot, Unit } from "@/lib/repo/eco/units";
import { StarInput } from "../../StarInput";
import { useEco } from "./useEco";
import { idsBetween, idsInRange } from "./logic";

type Progress = { kind: string; total: number; read: number; skipped: number; uncertain: number; percent: number };
const KIND_PLURAL: Record<string, string> = { chapter: "Chapters", issue: "Issues", volume: "Volumes", part: "Parts", collected: "Collected editions" };

/**
 * Chapters, issues and volumes. Tap marks read (with undo). Select mode: tap or shift-click to
 * pick a range, or type one, then mark them all. Order that isn't certain is flagged, not hidden.
 */
export function UnitsPanel({ mediaId, type, units, progress, nextId }: { mediaId: number; type: "manga" | "comic" | "book"; units: Unit[]; progress: Progress[]; nextId: number | null }) {
  const { busy, run } = useEco();
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [range, setRange] = useState({ from: "", to: "" });
  const [adding, setAdding] = useState({ kind: type === "comic" ? "issue" : "chapter", from: "", to: "" });

  const fine = units.filter((u) => u.kind === "chapter" || u.kind === "issue" || u.kind === "part");
  const volumes = units.filter((u) => u.kind === "volume");
  const collected = units.filter((u) => u.kind === "collected");
  const groups = useMemo(() => {
    const m = new Map<string, Unit[]>();
    for (const u of fine) {
      const k = u.continuity ?? "";
      m.set(k, [...(m.get(k) ?? []), u]);
    }
    return [...m.entries()];
  }, [fine]);
  const order = fine.map((u) => u.id);
  const byId = new Map(units.map((u) => [u.id, u]));

  const mark = (ids: number[], patch: Record<string, unknown>, ok: string) =>
    run<{ before: MarkSnapshot[] }>("units.mark", { ids, patch }, { ok, undo: (r) => ({ action: "units.restore", args: { before: r.before } }) });

  const tap = (u: Unit, e: React.MouseEvent) => {
    if (!selecting) {
      mark([u.id], { state: u.state === "read" ? "unread" : "read" }, u.state === "read" ? `${label(u)} marked unread.` : `${label(u)} read.`);
      return;
    }
    const next = new Set(sel);
    if (e.shiftKey && anchor != null) {
      idsBetween(order, anchor, u.id).forEach((id) => next.add(id));
    } else if (next.has(u.id)) next.delete(u.id);
    else next.add(u.id);
    setAnchor(u.id);
    setSel(next);
  };
  const selectRange = () => {
    const f = Number(range.from), t = Number(range.to || range.from);
    if (!range.from || !Number.isFinite(f)) return;
    setSel(new Set(idsInRange(fine, f, t)));
  };
  const bulk = (state: "read" | "unread" | "skipped") => {
    const ids = [...sel];
    if (!ids.length) return;
    mark(ids, { state }, `${ids.length} marked ${state === "skipped" ? "skipped" : state}.`).then((r) => r && setSel(new Set()));
  };
  const single = sel.size === 1 ? byId.get([...sel][0]) : undefined;

  return (
    <section className="panel eco-panel" id="chapters" aria-labelledby={`units-h-${mediaId}`}>
      <header className="eco-head">
        <h2 id={`units-h-${mediaId}`}>{type === "comic" ? "Issues" : type === "book" ? "Parts" : "Chapters"}</h2>
        <div className="unit-progress">
          {progress.map((p) => (
            <span key={p.kind} className="up">
              <b>{p.read}</b>/{p.total - p.skipped} {KIND_PLURAL[p.kind]?.toLowerCase() ?? p.kind} · {p.percent}%
              {p.skipped > 0 && <span className="hint"> ({p.skipped} skipped)</span>}
              <span className="bar" aria-hidden="true"><i style={{ width: `${p.percent}%` }} /></span>
            </span>
          ))}
        </div>
        {fine.length > 0 && (
          <button className="btn small push-left" aria-pressed={selecting} onClick={() => { setSelecting(!selecting); setSel(new Set()); }}>
            {selecting ? "Done selecting" : "Select"}
          </button>
        )}
      </header>

      {nextId && byId.get(nextId) && <p className="next-unit">Next up: <b>{label(byId.get(nextId)!)}</b>{byId.get(nextId)!.title ? ` · ${byId.get(nextId)!.title}` : ""}</p>}

      {selecting && (
        <div className="bulk-bar" role="toolbar" aria-label="Selected chapters">
          <span className="hint">{sel.size} selected · shift-click selects a run</span>
          <label className="range-pick">
            <span className="visually-hidden">From</span>
            <input className="input num" type="number" step="any" placeholder="From" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
            –
            <span className="visually-hidden">To</span>
            <input className="input num" type="number" step="any" placeholder="To" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
            <button type="button" className="btn small" onClick={selectRange}>Select range</button>
          </label>
          <button className="btn small primary" disabled={busy || !sel.size} onClick={() => bulk("read")}>Mark read</button>
          <button className="btn small" disabled={busy || !sel.size} onClick={() => bulk("unread")}>Unread</button>
          <button className="btn small" disabled={busy || !sel.size} onClick={() => bulk("skipped")}>Skip</button>
          {single && (
            <span className="unit-detail">
              <StarInput label={`Rating for ${label(single)}`} value={single.rating} onChange={(v) => mark([single.id], { rating: v }, v == null ? "Rating cleared." : `Rated ${v}.`)} />
              <button className="btn small" aria-pressed={single.favorite} onClick={() => mark([single.id], { favorite: !single.favorite }, single.favorite ? "Removed favourite." : "Favourited.")}>
                {single.favorite ? "♥ Favourite" : "♡ Favourite"}
              </button>
            </span>
          )}
        </div>
      )}

      {groups.map(([cont, list]) => (
        <div key={cont || "main"} className="unit-group">
          {(groups.length > 1 || cont) && <h3>{cont || "Main continuity"}</h3>}
          <div className="unit-grid" role="group" aria-label={cont || "Chapters"}>
            {list.map((u) => (
              <button
                key={u.id}
                type="button"
                className={`unit s-${u.state}${u.id === nextId ? " next" : ""}${sel.has(u.id) ? " sel" : ""}`}
                aria-pressed={selecting ? sel.has(u.id) : u.state === "read"}
                aria-label={`${label(u)}${u.title ? `, ${u.title}` : ""}, ${u.state}${u.orderCertain ? "" : ", order uncertain"}${u.rating ? `, rated ${u.rating}` : ""}`}
                title={[u.title, u.orderCertain ? null : "Reading order not certain", u.rating ? `${u.rating}★` : null].filter(Boolean).join(" · ") || undefined}
                onClick={(e) => tap(u, e)}
              >
                {u.number}
                {!u.orderCertain && <span className="badge-q" aria-hidden="true">?</span>}
                {u.favorite && <span className="badge-fav" aria-hidden="true">♥</span>}
                {u.rating != null && <span className="badge-r" aria-hidden="true">{u.rating}</span>}
              </button>
            ))}
          </div>
        </div>
      ))}
      {fine.some((u) => !u.orderCertain) && <p className="hint"><span className="badge-q inline">?</span> Reading order not certain for these. Check before marking.</p>}

      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          const from = Number(adding.from), to = Number(adding.to || adding.from);
          if (!(from >= 0) || !(to >= from)) return;
          run<number>("units.range", { mediaId, kind: adding.kind, from, to }, { ok: (n) => (n ? `Added ${n}.` : "Those were already there.") }).then(() => setAdding({ ...adding, from: "", to: "" }));
        }}
        aria-label="Add a range"
      >
        <select className="select" aria-label="Kind" value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value })}>
          <option value="chapter">Chapters</option>
          <option value="issue">Issues</option>
          <option value="volume">Volumes</option>
        </select>
        <input className="input num" type="number" min={0} placeholder="From" aria-label="From number" value={adding.from} onChange={(e) => setAdding({ ...adding, from: e.target.value })} />
        <input className="input num" type="number" min={0} placeholder="To" aria-label="To number" value={adding.to} onChange={(e) => setAdding({ ...adding, to: e.target.value })} />
        <button className="btn" disabled={busy || !adding.from}>Add range</button>
      </form>

      {volumes.length > 0 && (
        <div className="shelf-block">
          <h3>Volumes</h3>
          <div className="vol-shelf">
            {volumes.map((v) => (
              <button key={v.id} type="button" className={`vol s-${v.state}`} aria-pressed={v.state === "read"} onClick={() => mark([v.id], { state: v.state === "read" ? "unread" : "read" }, v.state === "read" ? `${label(v)} unread.` : `${label(v)} read.`)}>
                {v.coverUrl ? <img src={v.coverUrl} alt="" /> : <span className="vol-spine">{v.number}</span>}
                <span className="vol-label">Vol. {v.number}{v.title ? ` · ${v.title}` : ""}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {collected.length > 0 && (
        <div className="shelf-block">
          <h3>Collected editions</h3>
          <ul className="collected">
            {collected.map((c) => (
              <li key={c.id}>
                <b>{c.title ?? `Collected ${c.number}`}</b>
                <span className="hint">
                  {c.issueIds?.length ? `Collects ${c.issueIds.map((id) => byId.get(id)?.number).filter(Boolean).map((n) => `#${n}`).join(", ")}` : "No issues linked yet"}
                </span>
                {c.issueIds?.length ? (
                  <button className="btn small" disabled={busy} onClick={() => mark(c.issueIds!, { state: "read" }, `Marked the ${c.issueIds!.length} collected issues read.`)}>Mark its issues read</button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function label(u: Unit) {
  return u.kind === "issue" ? `#${u.number}` : u.kind === "volume" ? `Vol. ${u.number}` : u.kind === "part" ? `Part ${u.number}` : `Ch. ${u.number}`;
}
