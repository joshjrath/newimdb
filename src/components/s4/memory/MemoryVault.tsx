"use client";
import Link from "next/link";
import { useCallback, useEffect, useId, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { MemoryView } from "@/lib/s4/memory/memories";
import type { SubjectCard } from "@/lib/s4/contracts";
import { SubjectPicker } from "./SubjectPicker";

type Archive = { years: { year: number; count: number; favorites: number }[]; undated: number; byKind: { kind: string; count: number }[]; total: number; approved: number };
export interface VaultData { items: MemoryView[]; total: number; archive: Archive }
const KINDS: [string, string][] = [["memory", "Memory"], ["cinema", "Cinema visit"], ["convention", "Convention"], ["live", "Live event"], ["vacation", "Vacation"], ["first", "First experience"], ["nostalgia", "Nostalgia"], ["opinion", "Opinion change"], ["milestone", "Milestone"], ["shared", "Shared viewing"], ["other", "Other"]];
const KIND_LABEL = Object.fromEntries(KINDS);
const PRECISIONS: [string, string][] = [["none", "No date"], ["year", "Year"], ["month", "Month"], ["day", "Exact day"], ["approximate", "Around a day"], ["range", "Date range"]];
type Link_ = { subject: string; id: number; title: string };

function MemoryForm({ initial, onSaved, onCancel }: { initial?: MemoryView; onSaved: (m: MemoryView) => void; onCancel?: () => void }) {
  const toast = useToast();
  const idp = useId();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [kind, setKind] = useState<string>(initial?.kind ?? "memory");
  const [prec, setPrec] = useState<string>(initial?.datePrecision ?? "none");
  const [on, setOn] = useState(initial?.onDay ?? "");
  const [to, setTo] = useState(initial?.toDay ?? "");
  const [place, setPlace] = useState(initial?.place ?? "");
  const [links, setLinks] = useState<Link_[]>(initial?.links.map((l) => ({ subject: l.subject, id: l.id, title: l.title })) ?? []);
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const args = { title, body, kind, datePrecision: prec, onDay: prec === "none" ? null : on || null, toDay: prec === "range" ? to || null : null, place: place || null, links: links.map((l) => ({ subject: l.subject, id: l.id })) };
    try {
      const m = initial ? await eco<MemoryView>("memory.update", { id: initial.id, expectUpdatedAt: initial.updatedAt, ...args }) : await eco<MemoryView>("memory.create", args);
      toast.push("ok", initial ? "Memory updated" : "Memory saved");
      onSaved(m);
      if (!initial) (setTitle(""), setBody(""), setLinks([]), setOn(""), setTo(""), setPlace(""));
    } catch (err) { toast.push("error", (err as Error).message); } finally { setBusy(false); }
  };
  const dateInput = (v: string, set: (s: string) => void, label: string) =>
    prec === "year" ? <input aria-label={label} inputMode="numeric" pattern="\d{4}" placeholder="YYYY" value={v} onChange={(e) => set(e.target.value)} required />
    : prec === "month" ? <input aria-label={label} type="month" value={v} onChange={(e) => set(e.target.value)} required />
    : <input aria-label={label} type="date" value={v} onChange={(e) => set(e.target.value)} required />;
  return (
    <form className="mv-form" onSubmit={save} aria-label={initial ? "Edit memory" : "New memory"}>
      <label className="mv-field wide"><span className="mv-label">Title</span><input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} placeholder="e.g. Midnight premiere with friends" /></label>
      <label className="mv-field"><span className="mv-label">Kind</span><select value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <fieldset className="mv-field">
        <legend className="mv-label">When</legend>
        <select aria-label="Date precision" value={prec} onChange={(e) => (setPrec(e.target.value), setOn(""), setTo(""))}>{PRECISIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        {prec !== "none" && dateInput(on, setOn, prec === "range" ? "From" : "Date")}
        {prec === "range" && dateInput(to, setTo, "To")}
        <small className="sub">Only as precise as you remember — nothing is filled in for you.</small>
      </fieldset>
      <label className="mv-field"><span className="mv-label">Place (optional)</span><input value={place} onChange={(e) => setPlace(e.target.value)} maxLength={200} /></label>
      <label className="mv-field wide"><span className="mv-label">Your memory</span><textarea id={`${idp}-b`} rows={4} value={body} onChange={(e) => setBody(e.target.value)} maxLength={20000} /></label>
      <div className="mv-field wide">
        <SubjectPicker kinds={["media", "moment", "franchise", "character", "lore"]} label="Link titles, moments, franchises…" onPick={(h) => setLinks((x) => (x.some((l) => l.subject === h.subject && l.id === h.id) ? x : [...x, { subject: h.subject, id: h.id, title: h.title }]))} />
        {links.length > 0 && (
          <ul className="mv-links">{links.map((l) => <li key={`${l.subject}:${l.id}`} className="chip">{l.title} <button type="button" aria-label={`Remove ${l.title}`} onClick={() => setLinks((x) => x.filter((y) => y !== l))}>×</button></li>)}</ul>
        )}
      </div>
      <div className="mv-actions wide">
        <button className="btn primary" disabled={busy || !title.trim()}>{busy ? "Saving…" : initial ? "Save changes" : "Save memory"}</button>
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function ShareToggle({ m, onChange }: { m: MemoryView; onChange: (m: MemoryView) => void }) {
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const set = async (approved: boolean) => {
    try { onChange(await eco<MemoryView>("memory.share", { id: m.id, approved, confirm: approved })); toast.push("ok", approved ? "Approved for Ash HQ" : "No longer shared with Ash HQ"); } catch (e) { toast.push("error", (e as Error).message); }
    setAsking(false);
  };
  if (m.approvedForAsh) return <button className="btn small" onClick={() => set(false)} aria-label="Withdraw approval for Ash HQ">✓ Approved for Ash HQ · Withdraw</button>;
  if (!asking) return <button className="btn small ghost" onClick={() => setAsking(true)}>Approve for Ash HQ…</button>;
  return (
    <div className="mv-confirm" role="alertdialog" aria-label="Approve for Ash HQ">
      <p>Approve <strong>{m.title}</strong> for Ash HQ? Its title, text, date and linked titles may be sent once Ash HQ is connected. People and places are never sent. You can withdraw later.</p>
      <button className="btn small primary" onClick={() => set(true)}>Approve</button>
      <button className="btn small ghost" onClick={() => setAsking(false)}>Cancel</button>
    </div>
  );
}

function MemoryItem({ m, onChange, onDelete }: { m: MemoryView; onChange: (m: MemoryView) => void; onDelete: (id: number) => void }) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const del = async () => {
    try {
      const r = await eco<{ undoToken: string | null }>("memory.delete", { id: m.id });
      onDelete(m.id);
      toast.push("ok", "Memory deleted", r.undoToken ? { label: "Undo", run: () => eco("undo", { token: r.undoToken }).then(() => location.reload(), (e) => toast.push("error", (e as Error).message)) } : undefined);
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  if (editing) return <li className="mv-item panel"><MemoryForm initial={m} onSaved={(n) => (onChange(n), setEditing(false))} onCancel={() => setEditing(false)} /></li>;
  return (
    <li className={`mv-item${m.favorite ? " fav" : ""}`} id={`memory-${m.id}`}>
      <div className="mv-when"><span>{m.when}</span><small>{KIND_LABEL[m.kind] ?? m.kind}</small></div>
      <div className="mv-body">
        <h3>{m.title}</h3>
        {m.place && <p className="sub">{m.place}</p>}
        {m.body && <p className="mv-text">{m.body}</p>}
        {m.links.length > 0 && <p className="mv-links">{m.links.map((l: SubjectCard) => (l.href ? <Link key={`${l.subject}:${l.id}`} className="chip" href={l.href}>{l.title}</Link> : <span key={`${l.subject}:${l.id}`} className="chip">{l.title}</span>))}</p>}
        <div className="mv-actions">
          <button className="btn small ghost" aria-pressed={m.favorite} onClick={async () => { try { onChange(await eco<MemoryView>("memory.update", { id: m.id, favorite: !m.favorite })); } catch (e) { toast.push("error", (e as Error).message); } }}>{m.favorite ? "♥ Favourite" : "♡ Favourite"}</button>
          <button className="btn small ghost" onClick={() => setEditing(true)}>Edit</button>
          <ShareToggle m={m} onChange={onChange} />
          <button className="btn small ghost danger" onClick={del}>Delete</button>
        </div>
      </div>
    </li>
  );
}

export function MemoryVault({ initial, focus }: { initial: VaultData; focus?: number }) {
  const toast = useToast();
  const [d, setD] = useState(initial);
  const [year, setYear] = useState<number | "undated" | null>(null);
  const [kind, setKind] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(initial.total === 0);
  const [summary, setSummary] = useState<{ label: string; lines: string[] } | null>(null);
  const load = useCallback(async (offset = 0) => {
    try {
      const [r, archive] = await Promise.all([
        eco<{ items: MemoryView[]; total: number }>("memory.list", { ...(year != null ? { year } : {}), ...(kind ? { kind } : {}), ...(q.trim() ? { q } : {}), offset, limit: 40 }),
        eco<Archive>("memory.archive", {}),
      ]);
      setD((x) => ({ archive, total: r.total, items: offset ? [...x.items, ...r.items] : r.items }));
    } catch (e) { toast.push("error", (e as Error).message); }
  }, [year, kind, q, toast]);
  useEffect(() => { const t = setTimeout(() => load(0), q ? 200 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { if (typeof year === "number") eco<{ label: string; lines: string[] }>("memory.summary", { year }).then(setSummary, () => setSummary(null)); else setSummary(null); }, [year]);
  useEffect(() => { if (focus) document.getElementById(`memory-${focus}`)?.scrollIntoView({ block: "center" }); }, [focus]);

  return (
    <div className="mv-page">
      <nav className="mv-years" aria-label="Archive by year">
        <button className="chip" aria-pressed={year == null} onClick={() => setYear(null)}>Lifetime <small>{d.archive.total}</small></button>
        {d.archive.years.map((y) => <button key={y.year} className="chip" aria-pressed={year === y.year} onClick={() => setYear(y.year)}>{y.year} <small>{y.count}</small></button>)}
        {d.archive.undated > 0 && <button className="chip" aria-pressed={year === "undated"} onClick={() => setYear("undated")}>Undated <small>{d.archive.undated}</small></button>}
      </nav>
      <div className="mo-toolbar">
        <button className="btn primary" aria-expanded={adding} onClick={() => setAdding((x) => !x)}>{adding ? "Close" : "+ New memory"}</button>
        <input type="search" aria-label="Search memories" placeholder="Search memories" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Kind" value={kind ?? ""} onChange={(e) => setKind(e.target.value || null)}>
          <option value="">All kinds</option>
          {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <span className="sub">{d.archive.approved} approved for Ash HQ</span>
      </div>
      {adding && <section className="panel"><MemoryForm onSaved={(m) => (setD((x) => ({ ...x, items: [m, ...x.items], total: x.total + 1 })), load(0))} /></section>}
      {summary && (
        <aside className="panel mv-summary" aria-label={summary.label}>
          <p className="eyebrow">{summary.label}</p>
          <ul>{summary.lines.map((l) => <li key={l}>{l}</li>)}</ul>
        </aside>
      )}
      {d.items.length === 0 ? (
        <div className="panel empty-state">
          <h2>{d.archive.total ? "Nothing matches" : "Your Memory Vault is empty"}</h2>
          <p>Cinema nights, conventions, first times, shared marathons, the moment an opinion changed. Dates are optional — “around 2010” or no date at all is fine.</p>
        </div>
      ) : (
        <ol className="mv-timeline" aria-label="Memories, newest first; undated at the end">
          {d.items.map((m) => <MemoryItem key={m.id} m={m} onChange={(n) => setD((x) => ({ ...x, items: x.items.map((y) => (y.id === n.id ? n : y)) }))} onDelete={(id) => setD((x) => ({ ...x, items: x.items.filter((y) => y.id !== id), total: x.total - 1 }))} />)}
        </ol>
      )}
      {d.items.length < d.total && <button className="btn" onClick={() => load(d.items.length)}>Show more</button>}
    </div>
  );
}
