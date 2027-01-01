"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { suggestionsFor } from "@/lib/intel/assistant/suggest";

type Ctx = { kind: "home" | "title" | "queue" | "calendar" | "insights" | "together"; mediaId?: number; spaceId?: number };

const hrefFor = (context: Ctx, q?: string) => {
  const p = new URLSearchParams({ from: context.kind });
  if (context.mediaId) p.set("mediaId", String(context.mediaId));
  if (context.spaceId) p.set("spaceId", String(context.spaceId));
  if (q) p.set("q", q);
  return `/assistant?${p}`;
};

/**
 * A contextual way into the Assistant. Full size: a question box with suggestions for the page.
 * Compact: an "Ask" button that opens the same in a small popover. Asking only opens the
 * Assistant; nothing is changed.
 */
export function AskBox({ context, compact }: { context: Ctx; compact?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const id = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const suggestions = suggestionsFor(context.kind).slice(0, compact ? 3 : 4);
  const go = (question?: string) => router.push(hrefFor(context, question?.trim() || undefined));

  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", off);
    return () => {
      document.removeEventListener("mousedown", off);
      document.removeEventListener("keydown", off);
    };
  }, [open]);

  const form = (
    <form
      className="ask-form"
      onSubmit={(e) => {
        e.preventDefault();
        go(q);
      }}
    >
      <label className="visually-hidden" htmlFor={`${id}-q`}>
        Ask the Assistant
      </label>
      <input id={`${id}-q`} className="input small" value={q} onChange={(e) => setQ(e.target.value)} placeholder={context.kind === "title" ? "Ask about this title…" : "Ask about your library…"} maxLength={500} autoComplete="off" autoFocus={compact} />
      <button type="submit" className="btn small primary" disabled={!q.trim()}>
        Ask
      </button>
      <div className="chips ask-suggest">
        {suggestions.map((s) => (
          <button key={s} type="button" className="chip" onClick={() => go(s)}>
            {s}
          </button>
        ))}
      </div>
    </form>
  );

  if (!compact) return <div className="ask-box">{form}</div>;
  return (
    <div className="ask-box compact" ref={wrap}>
      <button type="button" className="btn small ask-trigger" aria-expanded={open} aria-controls={`${id}-pop`} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden="true">✦</span> {context.kind === "title" ? "Ask about this" : "Ask"}
      </button>
      {open && (
        <div className="ask-pop" id={`${id}-pop`} role="dialog" aria-label="Ask the Assistant">
          {form}
        </div>
      )}
    </div>
  );
}
