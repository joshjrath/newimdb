"use client";
import { useState } from "react";
import type { Access, Edition } from "@/lib/repo/eco/works";
import { useEco } from "./useEco";

const FORMATS = ["physical", "digital", "hardcover", "paperback", "ebook", "audiobook", "collected", "omnibus", "other"];
const ACCESS = ["owned", "subscription", "borrowed", "library", "rental", "free", "shared"];

/** Editions you know of, and how you can get at them (owned copy vs a subscription). */
export function EditionsPanel({ mediaId, type, editions, access, services }: { mediaId: number; type: string; editions: Edition[]; access: Access[]; services: { id: number; name: string }[] }) {
  const { busy, run } = useEco();
  const game = type === "game";
  const [ed, setEd] = useState({ label: "", format: game ? "digital" : "paperback", platform: "", pageCount: "", durationMin: "" });
  const [ac, setAc] = useState({ access: "owned", serviceId: "", editionId: "", platform: "" });

  return (
    <section className="panel eco-panel" aria-labelledby={`ed-h-${mediaId}`}>
      <header className="eco-head"><h2 id={`ed-h-${mediaId}`}>{game ? "Editions & access" : "Editions"}</h2></header>
      {editions.length ? (
        <ul className="ed-list">
          {editions.map((e) => (
            <li key={e.id}>
              <b>{e.label}</b>
              <span className="hint">{[e.format, e.platform, e.publisher, e.pageCount && `${e.pageCount} pages`, e.durationMin && `${Math.floor(e.durationMin / 60)} h ${e.durationMin % 60} min`, e.isbn && `ISBN ${e.isbn}`].filter(Boolean).join(" · ")}</span>
              <button className="btn small ghost push-left" aria-label={`Remove ${e.label}`} disabled={busy} onClick={() => run<{ row: unknown; runs: number[]; access: number[] } | null>("edition.remove", { id: e.id }, { ok: "Edition removed.", undo: (b) => (b ? { action: "edition.restore", args: b } : null) })}>✕</button>
            </li>
          ))}
        </ul>
      ) : <p className="hint">No editions recorded.</p>}
      <form
        className="toolbar"
        aria-label="Add an edition"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ed.label.trim()) return;
          run("edition.add", { mediaId, edition: { label: ed.label.trim(), format: ed.format, platform: ed.platform || null, pageCount: ed.pageCount ? Number(ed.pageCount) : null, durationMin: ed.durationMin ? Number(ed.durationMin) : null } }, { ok: "Edition added." }).then((r) => r && setEd({ ...ed, label: "", pageCount: "", durationMin: "" }));
        }}
      >
        <input className="input grow" aria-label="Edition name" placeholder={game ? "e.g. Deluxe Edition" : "e.g. 2021 paperback"} value={ed.label} onChange={(e) => setEd({ ...ed, label: e.target.value })} />
        <select className="select" aria-label="Format" value={ed.format} onChange={(e) => setEd({ ...ed, format: e.target.value })}>{FORMATS.map((f) => <option key={f}>{f}</option>)}</select>
        {game && <input className="input" aria-label="Platform" placeholder="Platform" value={ed.platform} onChange={(e) => setEd({ ...ed, platform: e.target.value })} />}
        {!game && ed.format !== "audiobook" && <input className="input num" type="number" min={1} aria-label="Pages" placeholder="Pages" value={ed.pageCount} onChange={(e) => setEd({ ...ed, pageCount: e.target.value })} />}
        {!game && ed.format === "audiobook" && <input className="input num" type="number" min={1} aria-label="Length in minutes" placeholder="Minutes" value={ed.durationMin} onChange={(e) => setEd({ ...ed, durationMin: e.target.value })} />}
        <button className="btn small" disabled={busy || !ed.label.trim()}>Add edition</button>
      </form>

      <h3>Access</h3>
      {access.length ? (
        <ul className="ed-list">
          {access.map((a) => (
            <li key={a.id}>
              <span className={`pill access-${a.access}`}>{a.access}</span>
              <span>{[a.serviceName, a.platform, editions.find((e) => e.id === a.editionId)?.label].filter(Boolean).join(" · ") || "—"}</span>
              <span className="hint">{[a.since && `since ${a.since}`, a.until && `until ${a.until}`].filter(Boolean).join(" · ")}</span>
              <button
                className="btn small ghost push-left"
                aria-label="Remove access"
                disabled={busy}
                onClick={() => run("access.remove", { id: a.id }, { ok: "Removed.", undo: () => ({ action: "access.add", args: { mediaId, access: a.access, editionId: a.editionId, serviceId: a.serviceId, platform: a.platform, since: a.since, until: a.until, note: a.note } }) })}
              >✕</button>
            </li>
          ))}
        </ul>
      ) : <p className="hint">Nothing recorded about how you can get at this.</p>}
      <form
        className="toolbar"
        aria-label="Add access"
        onSubmit={(e) => {
          e.preventDefault();
          run("access.add", { mediaId, access: ac.access, serviceId: ac.serviceId ? Number(ac.serviceId) : null, editionId: ac.editionId ? Number(ac.editionId) : null, platform: ac.platform || null }, { ok: "Access added." }).then((r) => r && setAc({ ...ac, platform: "" }));
        }}
      >
        <select className="select" aria-label="Access type" value={ac.access} onChange={(e) => setAc({ ...ac, access: e.target.value })}>{ACCESS.map((f) => <option key={f}>{f}</option>)}</select>
        {ac.access === "subscription" && (
          <select className="select" aria-label="Service" value={ac.serviceId} onChange={(e) => setAc({ ...ac, serviceId: e.target.value })}>
            <option value="">Service…</option>
            {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        {editions.length > 0 && (
          <select className="select" aria-label="Edition" value={ac.editionId} onChange={(e) => setAc({ ...ac, editionId: e.target.value })}>
            <option value="">Any edition</option>
            {editions.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        )}
        {game && <input className="input" aria-label="Platform" placeholder="Platform" value={ac.platform} onChange={(e) => setAc({ ...ac, platform: e.target.value })} />}
        <button className="btn small" disabled={busy}>Add</button>
        <a className="hint" href="/services">Services →</a>
      </form>
    </section>
  );
}
