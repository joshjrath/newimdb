"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { eco } from "@/lib/client/eco";
import { posterSrc } from "@/lib/client/api";
import { useToast } from "../Toasts";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import type { Rec, RecMode, RecResult } from "@/lib/intel/contracts";

export interface ModeInfo {
  mode: RecMode;
  label: string;
  blurb: string;
}
type FeedbackKind = "interested" | "not_interested" | "experienced" | "less_like_this" | "save" | "dismiss";
const FEEDBACK: { kind: FeedbackKind; label: string; hides: boolean }[] = [
  { kind: "interested", label: "Interested", hides: false },
  { kind: "save", label: "Save for later", hides: false },
  { kind: "experienced", label: "Already experienced", hides: true },
  { kind: "less_like_this", label: "Less like this", hides: true },
  { kind: "not_interested", label: "Not interested", hides: true },
  { kind: "dismiss", label: "Dismiss", hides: true },
];
const ORIGIN_LABEL: Record<Rec["origin"], string> = { library: "In your library", live: "Live", cached: "Cached catalogue", sample: "Sample data (not live)" };
const KINDS: MediaType[] = ["movie", "tv", "anime", "game", "book", "manga", "comic"];

/** Personalised recommendations in ten modes, each pick with its reasons and feedback. */
export function ForYou({ modes, initial, saved }: { modes: ModeInfo[]; initial: RecResult; saved: { id: number; key: string; title: string; href?: string }[] }) {
  const [mode, setMode] = useState<RecMode>(initial.mode);
  const [types, setTypes] = useState<MediaType[]>([]);
  const [data, setData] = useState<RecResult>(initial);
  const [loading, setLoading] = useState(false);
  const [gone, setGone] = useState<Set<string>>(new Set());
  const toast = useToast();
  const first = useRef(true);

  const load = useCallback(async (m: RecMode, t: MediaType[]) => {
    setLoading(true);
    try {
      setData(await eco<RecResult>("rec.list", { mode: m, limit: 30, ...(t.length ? { types: t } : {}) }));
      setGone(new Set());
    } catch (e) {
      toast.push("error", (e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void load(mode, types);
    const u = new URL(window.location.href);
    u.searchParams.set("mode", mode);
    window.history.replaceState(null, "", u.toString());
  }, [mode, types, load]);

  const feedback = async (r: Rec, kind: FeedbackKind, hides: boolean) => {
    try {
      const res = await eco<{ id: number }>("rec.feedback", { key: r.key, kind, mode, title: r.title });
      if (hides) setGone((g) => new Set(g).add(r.key));
      toast.push("ok", `${FEEDBACK.find((f) => f.kind === kind)!.label}: ${r.title}`, {
        label: "Undo",
        run: () => {
          eco("rec.undoFeedback", { id: res.id })
            .then(() => {
              toast.push("info", "Undone.");
              void load(mode, types);
            })
            .catch((e) => toast.push("error", `Couldn't undo: ${(e as Error).message}`));
        },
      });
      if (!hides) void load(mode, types);
    } catch (e) {
      toast.push("error", (e as Error).message);
    }
  };

  const items = data.items.filter((i) => !gone.has(i.key));
  const info = modes.find((m) => m.mode === mode)!;
  return (
    <div className="rx">
      <nav className="rx-modes" aria-label="Recommendation modes">
        {modes.map((m) => (
          <button key={m.mode} type="button" className="chip" aria-pressed={m.mode === mode} onClick={() => setMode(m.mode)}>
            {m.label}
          </button>
        ))}
      </nav>
      <div className="rx-head">
        <div>
          <h2 className="display">{info.label}</h2>
          <p className="hint">{info.blurb}</p>
        </div>
        <div className="chips rx-kinds" role="group" aria-label="Formats">
          {KINDS.map((k) => (
            <button key={k} type="button" className="chip" aria-pressed={types.includes(k)} onClick={() => setTypes((t) => (t.includes(k) ? t.filter((x) => x !== k) : [...t, k]))}>
              {TYPE_LABEL[k]}
            </button>
          ))}
        </div>
      </div>
      <p className="hint rx-basis" aria-live="polite">
        {loading ? "Working it out…" : `Based on ${data.basis.charAt(0).toLowerCase()}${data.basis.slice(1)}`}
        {data.providers?.length ? <> · Sources: {data.providers.map((p) => `${p.name} (${p.state})`).join(", ")}</> : null}
      </p>

      {data.state !== "ok" || !items.length ? (
        <div className="empty-state rx-empty">
          <b>{data.state === "insufficient" ? "Not enough to go on yet" : data.state === "unavailable" ? "Unavailable right now" : "Nothing here right now"}</b>
          <p>{data.basis}</p>
          {data.state === "insufficient" ? <Link className="btn small" href="/watch/all">Rate a few titles</Link> : null}
        </div>
      ) : (
        <ol className={`rx-list${loading ? " is-loading" : ""}`}>
          {items.map((r, i) => (
            <RecCard key={r.key} r={r} rank={i + 1} onFeedback={feedback} />
          ))}
        </ol>
      )}

      {saved.length ? (
        <section className="rx-saved" aria-label="Saved for later">
          <h3 className="display">Saved for later</h3>
          <ul>
            {saved.map((s) => (
              <li key={s.id}>{s.href ? <Link href={s.href}>{s.title}</Link> : s.title}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function RecCard({ r, rank, onFeedback }: { r: Rec; rank: number; onFeedback: (r: Rec, k: FeedbackKind, hides: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const src = posterSrc(r.posterUrl ?? null);
  const Title = r.href ? (
    <Link href={r.href} className="rx-title">{r.title}</Link>
  ) : (
    <span className="rx-title">{r.title}</span>
  );
  return (
    <li className={`rx-card origin-${r.origin}`}>
      <span className="rx-rank" aria-hidden="true">{rank}</span>
      <div className="rx-poster">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" loading="lazy" />
        ) : (
          <span>{r.title.slice(0, 1)}</span>
        )}
      </div>
      <div className="rx-body">
        <div className="rx-top">
          {Title}
          <span className="rx-meta">
            {TYPE_LABEL[r.type]}
            {r.year ? ` · ${r.year}` : ""}
            {r.commitment ? ` · ${r.commitment.label}` : ""}
          </span>
        </div>
        <div className="rx-tags">
          <span className={`rx-origin o-${r.origin}`}>{ORIGIN_LABEL[r.origin]}</span>
          {r.line ? <span className="rx-line">{r.line}</span> : null}
        </div>
        <p className="rx-why">{r.reasons[0]?.text}</p>
        {r.reasons.length > 1 ? (
          <button type="button" className="btn ghost small rx-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Less" : `Why? ${r.reasons.length - 1} more`}
          </button>
        ) : null}
        {open ? (
          <ul className="rx-reasons">
            {r.reasons.slice(1).map((e, i) => (
              <li key={i}>{e.href ? <Link href={e.href}>{e.text}</Link> : e.text}</li>
            ))}
          </ul>
        ) : null}
        <details className="rx-fb">
          <summary className="btn small">Feedback</summary>
          <div className="rx-fb-menu" role="group" aria-label={`Feedback on ${r.title}`}>
            {FEEDBACK.map((f) => (
              <button key={f.kind} type="button" className="btn small" onClick={(e) => {
                (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open");
                onFeedback(r, f.kind, f.hides);
              }}>
                {f.label}
              </button>
            ))}
          </div>
        </details>
      </div>
    </li>
  );
}
