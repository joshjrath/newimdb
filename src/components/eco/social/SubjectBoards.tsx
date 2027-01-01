"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { api, posterSrc } from "@/lib/client/api";
import { useAction } from "@/components/useAction";
import { useToast } from "@/components/Toasts";
import { SUBJECTS, SUBJECT_LABEL, TIERS } from "./labels";

type Entry = { entityId: number; tier: string | null; label: string; sub: string | null; imageUrl: string | null };
type Board = { id: number; name: string; mode: "top" | "tiers"; subject: string; entries: Entry[] };
type Summary = { id: number; name: string; mode: string; subject: string; count: number };

/** Rankings of things that aren't titles: characters, seasons, episodes, arcs, franchises, chapters, playthroughs. */
export function SubjectBoards({ boards, open }: { boards: Summary[]; open: Board | null }) {
  const [name, setName] = useState("");
  const [subject, setSubject] = useState<string>("character");
  const [mode, setMode] = useState<"top" | "tiers">("tiers");
  const { busy, run } = useAction();
  const router = useRouter();
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await run(() => eco<{ id: number }>("board.create", { name: name || SUBJECT_LABEL[subject], subject, mode }));
    if (r) {
      setName("");
      router.push(`/rankings?view=boards&board=${r.id}`);
      router.refresh();
    }
  };
  return (
    <div className="stack loose">
      <div className="sb-index">
        {boards.length === 0 ? (
          <p className="hint">No boards yet. Rank your favourite characters, the best seasons of a show, the arcs of a manga, or your playthroughs.</p>
        ) : (
          <nav className="chip-row" aria-label="Your boards">
            {boards.map((b) => (
              <Link key={b.id} className="chip" href={`/rankings?view=boards&board=${b.id}`} aria-current={open?.id === b.id ? "page" : undefined}>
                {b.name} <small>· {SUBJECT_LABEL[b.subject] ?? b.subject} · {b.count}</small>
              </Link>
            ))}
          </nav>
        )}
        <form className="toolbar panel inline-form" onSubmit={create}>
          <label className="grow">
            <span className="visually-hidden">Board name</span>
            <input className="input" value={name} maxLength={100} placeholder="New board, e.g. Favourite villains" onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            <span className="visually-hidden">What to rank</span>
            <select className="select" value={subject} onChange={(e) => setSubject(e.target.value)}>
              {SUBJECTS.map((s) => <option key={s} value={s}>{SUBJECT_LABEL[s]}</option>)}
            </select>
          </label>
          <label>
            <span className="visually-hidden">Style</span>
            <select className="select" value={mode} onChange={(e) => setMode(e.target.value as "top" | "tiers")}>
              <option value="tiers">Tier list</option>
              <option value="top">Numbered list</option>
            </select>
          </label>
          <button className="btn primary" disabled={busy}>Create board</button>
        </form>
      </div>
      {open && <BoardEditor key={open.id} initial={open} />}
    </div>
  );
}

function BoardEditor({ initial }: { initial: Board }) {
  const [entries, setEntries] = useState(initial.entries);
  const [q, setQ] = useState("");
  const [cands, setCands] = useState<Entry[]>([]);
  const { busy, run } = useAction();
  const toast = useToast();
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      eco<Entry[]>("board.candidates", { subject: initial.subject, q: q.trim() }).then((r) => setCands(r.map((c) => ({ ...c, tier: null }))), () => {});
    }, 200);
  }, [q, initial.subject]);

  const save = async (next: Entry[], msg: string) => {
    const prev = entries;
    setEntries(next);
    const before = await run(() => eco<{ entityId: number; tier: string | null }[]>("board.entries", { id: initial.id, entries: next.map((e) => ({ entityId: e.entityId, tier: e.tier })) }));
    if (!before) return setEntries(prev);
    toast.push("ok", msg, {
      label: "Undo",
      run: async () => {
        await eco("board.entries", { id: initial.id, entries: before });
        setEntries(prev);
      },
    });
  };
  const onBoard = new Set(entries.map((e) => e.entityId));
  const add = (c: Entry) => save([...entries, { ...c, tier: initial.mode === "tiers" ? "B" : null }], `Added ${c.label}.`);
  const remove = (e: Entry) => save(entries.filter((x) => x.entityId !== e.entityId), `Removed ${e.label}.`);
  const move = (e: Entry, d: -1 | 1) => {
    const i = entries.indexOf(e);
    const j = i + d;
    if (j < 0 || j >= entries.length) return;
    const next = [...entries];
    [next[i], next[j]] = [next[j], next[i]];
    save(next, "Order saved.");
  };
  const setTier = (e: Entry, tier: string) => save(entries.map((x) => (x.entityId === e.entityId ? { ...x, tier } : x)), `${e.label} → ${tier}.`);
  const deleteBoard = async () => {
    if (!window.confirm(`Delete the board “${initial.name}”? The characters, seasons and titles in it are not affected.`)) return;
    if ((await run(() => api(`/api/rankings/boards/${initial.id}`, { method: "DELETE" }), { ok: `Deleted ${initial.name}.`, onUndone: () => router.refresh() })) !== undefined) {
      router.push("/rankings?view=boards");
      router.refresh();
    }
  };

  const row = (e: Entry, rank?: number) => (
    <li key={e.entityId} className="sb-entry">
      {rank != null && <span className="sb-rank">{rank}</span>}
      <span className="sb-img" style={posterSrc(e.imageUrl) ? { backgroundImage: `url(${posterSrc(e.imageUrl)})` } : undefined} aria-hidden="true" />
      <span className="sb-text">
        <b>{e.label}</b>
        {e.sub && <small>{e.sub}</small>}
      </span>
      <span className="sb-actions">
        {initial.mode === "tiers" ? (
          <select className="select small" aria-label={`Tier for ${e.label}`} value={e.tier ?? "B"} disabled={busy} onChange={(ev) => setTier(e, ev.target.value)}>
            {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        ) : (
          <>
            <button className="btn small" aria-label={`Move ${e.label} up`} disabled={busy || entries[0] === e} onClick={() => move(e, -1)}>↑</button>
            <button className="btn small" aria-label={`Move ${e.label} down`} disabled={busy || entries[entries.length - 1] === e} onClick={() => move(e, 1)}>↓</button>
          </>
        )}
        <button className="btn small ghost" aria-label={`Remove ${e.label}`} disabled={busy} onClick={() => remove(e)}>✕</button>
      </span>
    </li>
  );

  return (
    <section className="stack" aria-labelledby="sb-title">
      <header className="toolbar sb-head">
        <h2 id="sb-title" className="grow">
          {initial.name} <small className="hint">· {SUBJECT_LABEL[initial.subject]} · {initial.mode === "tiers" ? "tier list" : "numbered"}</small>
        </h2>
        <button className="btn small danger" onClick={deleteBoard} disabled={busy}>Delete board</button>
      </header>
      <div className="sb-layout">
        <div className="stack tight">
          {entries.length === 0 && <p className="hint">Empty. Add from the list on the right.</p>}
          {initial.mode === "tiers" ? (
            TIERS.map((t) => {
              const inTier = entries.filter((e) => (e.tier ?? "B") === t);
              return (
                <div key={t} className={`sb-tier tier-${t}`}>
                  <span className="sb-tier-key">{t}</span>
                  <ul className="sb-list">{inTier.length ? inTier.map((e) => row(e)) : <li className="hint sb-empty">—</li>}</ul>
                </div>
              );
            })
          ) : (
            <ol className="sb-list">{entries.map((e, i) => row(e, i + 1))}</ol>
          )}
        </div>
        <aside className="panel stack tight sb-cands" aria-label="Add to this board">
          <label className="field">
            <span>Find {SUBJECT_LABEL[initial.subject].toLowerCase()}</span>
            <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" />
          </label>
          {initial.subject === "character" && <p className="hint">Characters come from your title pages. <Link href="/characters">Manage characters →</Link></p>}
          <ul className="sb-list">
            {cands.filter((c) => !onBoard.has(c.entityId)).slice(0, 30).map((c) => (
              <li key={c.entityId} className="sb-entry">
                <span className="sb-img" style={posterSrc(c.imageUrl) ? { backgroundImage: `url(${posterSrc(c.imageUrl)})` } : undefined} aria-hidden="true" />
                <span className="sb-text">
                  <b>{c.label}</b>
                  {c.sub && <small>{c.sub}</small>}
                </span>
                <button className="btn small" disabled={busy} onClick={() => add(c)} aria-label={`Add ${c.label}`}>+ Add</button>
              </li>
            ))}
            {cands.length === 0 && <li className="hint">Nothing to add yet.</li>}
          </ul>
        </aside>
      </div>
    </section>
  );
}
