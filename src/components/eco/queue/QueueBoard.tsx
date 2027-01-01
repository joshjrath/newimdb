"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import { mediaHref } from "@/lib/domain/links";
import { posterSrc } from "@/lib/posterSrc";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import type { QueueItem, Lane } from "@/lib/repo/eco/queue";

const LANES: Lane[] = ["up_next", "high", "normal", "someday"];
const LANE_LABEL: Record<Lane, string> = { up_next: "Up next", high: "High priority", normal: "Queue", someday: "Someday" };
type Layout = Record<Lane, number[]>;

const layoutOf = (items: QueueItem[]): Layout => {
  const l: Layout = { up_next: [], high: [], normal: [], someday: [] };
  for (const i of items) l[i.lane].push(i.mediaId);
  return l;
};
const remainingText = (r: QueueItem["remaining"]) => (r ? (r.unit === "percent" ? `${Math.round(r.amount)}% to go` : `${Math.round(r.amount)} ${r.unit} left`) : null);

/**
 * The queue in priority lanes. Drag (mouse, pen or touch) to reorder or move between lanes;
 * every move also has buttons (↑ ↓ and a lane picker) for keyboard and screen-reader use.
 * Each change saves the whole arrangement and offers Undo back to the exact previous one.
 */
export function QueueBoard({ initial }: { initial: QueueItem[] }) {
  const router = useRouter();
  const toast = useToast();
  const [items, setItems] = useState(initial);
  const [layout, setLayout] = useState<Layout>(() => layoutOf(initial));
  const [drag, setDrag] = useState<{ id: number; overLane: Lane; overIndex: number } | null>(null);
  const [live, setLive] = useState("");
  const byId = new Map(items.map((i) => [i.mediaId, i]));
  const laneRefs = useRef<Partial<Record<Lane, HTMLOListElement | null>>>({});

  useEffect(() => {
    setItems(initial);
    setLayout(layoutOf(initial));
  }, [initial]);

  const save = async (next: Layout, message: string) => {
    const prev = layout;
    setLayout(next);
    setLive(message);
    try {
      const before = await eco<{ lanes: Partial<Layout> }>("queue.arrange", { layout: { lanes: next } });
      toast.push("ok", message, {
        label: "Undo",
        run: async () => {
          setLayout({ up_next: [], high: [], normal: [], someday: [], ...before.lanes } as Layout);
          await eco("queue.arrange", { layout: before });
          router.refresh();
        },
      });
      router.refresh();
    } catch (e) {
      setLayout(prev);
      toast.push("error", `Not saved: ${(e as Error).message}`);
    }
  };

  const move = (id: number, lane: Lane, index: number) => {
    const next: Layout = { up_next: [...layout.up_next], high: [...layout.high], normal: [...layout.normal], someday: [...layout.someday] };
    for (const l of LANES) next[l] = next[l].filter((x) => x !== id);
    next[lane].splice(Math.max(0, Math.min(index, next[lane].length)), 0, id);
    const t = byId.get(id)?.title ?? "Title";
    return save(next, `${t} moved to ${LANE_LABEL[lane]}, position ${Math.min(index, next[lane].length - 1) + 1}.`);
  };

  const remove = async (id: number) => {
    const it = byId.get(id);
    if (!it) return;
    try {
      await eco("queue.remove", { mediaId: id });
      setItems((xs) => xs.filter((x) => x.mediaId !== id));
      setLayout((l) => Object.fromEntries(LANES.map((k) => [k, l[k].filter((x) => x !== id)])) as Layout);
      toast.push("ok", `${it.title} removed from the queue.`, {
        label: "Undo",
        run: async () => {
          await eco("queue.add", { mediaId: id, lane: it.lane, note: it.note });
          await eco("queue.arrange", { layout: { lanes: layout } });
          router.refresh();
        },
      });
      router.refresh();
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };

  const saveNote = async (id: number, note: string) => {
    try {
      await eco("queue.note", { mediaId: id, note });
      toast.push("ok", "Note saved.");
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };

  // Pointer drag: works for mouse, pen and touch. The handle starts it; lanes are hit-tested.
  const startDrag = (e: React.PointerEvent, id: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = LANES.find((l) => layout[l].includes(id))!;
    setDrag({ id, overLane: from, overIndex: layout[from].indexOf(id) });
    const onMove = (ev: PointerEvent) => {
      for (const l of LANES) {
        const el = laneRefs.current[l];
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top - 24 && ev.clientY <= r.bottom + 24) {
          const rows = [...el.querySelectorAll<HTMLElement>("[data-qid]")].filter((x) => Number(x.dataset.qid) !== id);
          let idx = rows.length;
          for (let i = 0; i < rows.length; i++) {
            const rr = rows[i].getBoundingClientRect();
            if (ev.clientY < rr.top + rr.height / 2) {
              idx = i;
              break;
            }
          }
          setDrag({ id, overLane: l, overIndex: idx });
          return;
        }
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDrag((d) => {
        if (d) {
          const curLane = LANES.find((l) => layout[l].includes(d.id))!;
          const curIdx = layout[curLane].filter((x) => x !== d.id).length >= 0 ? layout[curLane].indexOf(d.id) : 0;
          if (curLane !== d.overLane || curIdx !== d.overIndex) void move(d.id, d.overLane, d.overIndex);
        }
        return null;
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const total = LANES.reduce((n, l) => n + layout[l].length, 0);
  if (!total)
    return (
      <div className="empty-state">
        <h2>Your queue is empty</h2>
        <p>Add titles from any title page or library card with “Add to queue”.</p>
        <Link className="btn primary" href="/watch/all">Open the library</Link>
      </div>
    );

  return (
    <div className="q-board" aria-label="Queue lanes">
      <p className="visually-hidden" aria-live="polite">{live}</p>
      {LANES.map((lane) => {
        const ids = layout[lane];
        const showing = drag ? ids.filter((x) => x !== drag.id) : ids;
        return (
          <section key={lane} className={`q-lane lane-${lane}${drag?.overLane === lane ? " is-over" : ""}`} aria-labelledby={`lane-${lane}`}>
            <header>
              <h2 id={`lane-${lane}`}>{LANE_LABEL[lane]}</h2>
              <span className="n">{ids.length}</span>
            </header>
            <ol ref={(el) => void (laneRefs.current[lane] = el)} className="q-list">
              {showing.length === 0 && !(drag?.overLane === lane) && <li className="q-empty">Nothing here. Drag a title in, or use “Move to”.</li>}
              {showing.map((id, i) => {
                const it = byId.get(id);
                if (!it) return null;
                const gap = drag?.overLane === lane && drag.overIndex === i;
                return (
                  <li key={id} data-qid={id} className={`q-item${gap ? " gap-before" : ""}`}>
                    <QueueRow item={it} index={i} count={ids.length} lane={lane} onDrag={(e) => startDrag(e, id)} onMove={(l, idx) => move(id, l, idx)} onRemove={() => remove(id)} onNote={(n) => saveNote(id, n)} />
                  </li>
                );
              })}
              {drag?.overLane === lane && drag.overIndex >= showing.length && <li className="q-drop" aria-hidden="true" />}
            </ol>
          </section>
        );
      })}
      {drag && byId.get(drag.id) && <div className="q-dragging" aria-hidden="true">Moving {byId.get(drag.id)!.title}</div>}
    </div>
  );
}

function QueueRow({ item, index, count, lane, onDrag, onMove, onRemove, onNote }: { item: QueueItem; index: number; count: number; lane: Lane; onDrag: (e: React.PointerEvent) => void; onMove: (lane: Lane, index: number) => void; onRemove: () => void; onNote: (n: string) => void }) {
  const [note, setNote] = useState(item.note);
  const [editing, setEditing] = useState(false);
  const left = remainingText(item.remaining);
  const href = mediaHref({ id: item.mediaId, type: item.type as MediaType, title: item.title });
  return (
    <div className={`q-row t-${item.type}`}>
      <button className="q-handle" aria-label={`Drag ${item.title}`} title="Drag to move" onPointerDown={onDrag} tabIndex={-1}>
        <span aria-hidden="true">⠿</span>
      </button>
      <Link className="q-poster" href={href} tabIndex={-1} aria-hidden="true">
        {item.posterUrl ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={posterSrc(item.posterUrl)!} alt="" loading="lazy" /> : <span />}
      </Link>
      <div className="q-main">
        <Link className="q-title" href={href}>{item.title}</Link>
        <div className="q-meta">
          <span className={`kind-tag t-${item.type}`}>{TYPE_LABEL[item.type as MediaType]}</span>
          {item.year && <span>{item.year}</span>}
          {left && <span>{left}</span>}
          {item.type === "movie" && item.runtimeMin && !left && <span>{item.runtimeMin} min</span>}
        </div>
        {editing ? (
          <form
            className="q-note-form"
            onSubmit={(e) => {
              e.preventDefault();
              onNote(note);
              setEditing(false);
            }}
          >
            <label className="visually-hidden" htmlFor={`qn-${item.mediaId}`}>Note for {item.title}</label>
            <input id={`qn-${item.mediaId}`} className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} autoFocus />
            <button className="btn small">Save</button>
          </form>
        ) : (
          note && <p className="q-note">{note}</p>
        )}
      </div>
      <div className="q-actions" role="group" aria-label={`Move ${item.title}`}>
        <button className="btn small ghost" disabled={index === 0} onClick={() => onMove(lane, index - 1)} aria-label={`Move ${item.title} up`}>↑</button>
        <button className="btn small ghost" disabled={index >= count - 1} onClick={() => onMove(lane, index + 1)} aria-label={`Move ${item.title} down`}>↓</button>
        <label className="visually-hidden" htmlFor={`ql-${item.mediaId}`}>Move {item.title} to lane</label>
        <select id={`ql-${item.mediaId}`} className="select small" value={lane} onChange={(e) => onMove(e.target.value as Lane, 0)}>
          {LANES.map((l) => (
            <option key={l} value={l}>{l === lane ? LANE_LABEL[l] : `Move to ${LANE_LABEL[l]}`}</option>
          ))}
        </select>
        <button className="btn small ghost" onClick={() => setEditing((x) => !x)} aria-label={`Note for ${item.title}`}>✎</button>
        <button className="btn small ghost" onClick={onRemove} aria-label={`Remove ${item.title} from the queue`}>×</button>
      </div>
    </div>
  );
}
