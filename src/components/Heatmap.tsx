"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { burstConfetti } from "./confetti";
import type { EpisodeView, SegmentView } from "@/lib/domain/types";
import { activePointer, allEpisodes, computeProgress, episodeAverage, episodeCode, isUnaired, orderedSegments, sortedEpisodes } from "@/lib/domain/progress";
import { RATING_BANDS, RATING_STEPS, formatScore, ratingBand } from "@/lib/domain/rating";
import { resolveAssessment, type AssessmentPatch } from "@/lib/domain/assessment";
import type { BulkAssessAction } from "@/lib/schemas";
import { api } from "@/lib/client/api";
import { useToast } from "./Toasts";
import { ProgressBar } from "./ProgressBar";
import { useNarrow } from "./useNarrow";

type OpenEditor = { segId: number; epId: number; rect: DOMRect };
type OnOpen = (seg: SegmentView, ep: EpisodeView, el: HTMLElement, ev: React.MouseEvent) => void;
type Flat = { seg: SegmentView; ep: EpisodeView };

/** Typed ratings: "4" → 4, "4" then "5" (or ".") → 4.5, "0" then "5" → 0.5. */
const HALF_WINDOW_MS = 450;

function cellText(e: EpisodeView) {
  if (e.rating != null) return formatScore(e.rating);
  if (isUnaired(e)) return "TBA";
  return e.state === "watched" ? "✓" : e.state === "skipped" ? "N/A" : "?";
}

type Company = "together" | "alone";
/** Who an episode is for: its own mark, else the show's default. */
const companyOf = (e: EpisodeView, def: Company): Company => e.company ?? def;
/** An episode marked the other way from the show's default (gets a badge). */
const isException = (e: EpisodeView, def: Company) => companyOf(e, def) !== def;

function cellLabel(seg: SegmentView, e: EpisodeView, withName?: string | null, def: Company = "together") {
  const state =
    e.rating != null ? `rated ${e.rating} of 5`
    : e.state === "watched" ? "watched, not rated"
    : e.state === "skipped" ? "skipped (N/A)"
    : isUnaired(e) ? `not out yet${e.airDate && e.airDate !== "TBA" ? ` (airs ${e.airDate})` : ""}`
    : "not watched";
  return [episodeCode(seg, e), e.title, state, e.favorite && "one of your favourites", e.filler && "filler", withName && (companyOf(e, def) === "alone" ? `on your own` : `with ${withName}`)].filter(Boolean).join(", ");
}

/** One heatmap cell. Memoised so a save re-renders only the cell that changed. */
const EpisodeCell = memo(function EpisodeCell({ seg, ep, isNext, busy, selected, focusable, withName, def = "together", onOpen, onFocusCell }: {
  seg: SegmentView;
  withName?: string | null;
  def?: Company;
  ep: EpisodeView;
  isNext: boolean;
  busy: boolean;
  selected: boolean;
  focusable: boolean;
  onOpen: OnOpen;
  onFocusCell: (id: number) => void;
}) {
  const label = cellLabel(seg, ep, withName, def);
  const mark = withName && isException(ep, def) ? (companyOf(ep, def) === "alone" ? "solo" : "duo") : null;
  const band = ep.rating != null ? ratingBand(ep.rating).key : isUnaired(ep) ? "unaired" : ep.state;
  return (
    <button
      id={`ep-${ep.id}`}
      data-ep={ep.id}
      data-n={ep.number}
      tabIndex={focusable ? 0 : -1}
      aria-pressed={selected || undefined}
      className={["cell", band, ep.filler && "filler", ep.favorite && "fav", mark, isNext && "next", busy && "busy", selected && "sel"].filter(Boolean).join(" ")}
      aria-label={label}
      title={label}
      onFocus={() => onFocusCell(ep.id)}
      onClick={(ev) => onOpen(seg, ep, ev.currentTarget, ev)}
    >
      {cellText(ep)}
    </button>
  );
});

export function Heatmap({ mediaId, initial, initialSegment, onSegments, ignoreFiller = false, title, withName = null, watchDefault = null }: { mediaId: number; initial: SegmentView[]; initialSegment?: number | null; onSegments?: (s: SegmentView[]) => void; /** Anime: unwatched filler isn't counted, and Up next skips it. */ ignoreFiller?: boolean; /** For the celebration when you finish it. */ title?: string; /** Who you watch it with: episodes can be marked fine to watch without them. */ withName?: string | null; /** Usually watched together (default) or on your own. */ watchDefault?: Company | null }) {
  const [segments, setSegments] = useState(initial);
  const [def, setDef] = useState<Company>(watchDefault ?? "together");
  // Let the page know (e.g. the season editor next to the grid) after each change.
  const reported = useRef(initial);
  useEffect(() => {
    if (segments !== reported.current) {
      reported.current = segments;
      onSegments?.(segments);
    }
  }, [segments, onSegments]);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [selection, setSelection] = useState<ReadonlySet<number>>(new Set());
  const anchor = useRef<number | null>(null);
  const typed = useRef<{ digit: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [view, setView] = useState<"grid" | number>(initialSegment && initial.some((s) => s.id === initialSegment) ? initialSegment : "grid");
  const [open, setOpen] = useState<OpenEditor | null>(null);
  // "Unwatched": hide what you've watched or skipped (and episodes not out yet), so a long
  // anime shows just what's left. For anime, filler can be hidden too. Remembered per show.
  const prefKey = `eps-filter-${mediaId}`;
  const [onlyLeft, setOnlyLeft] = useState(false);
  const [hideFiller, setHideFiller] = useState(false);
  // "Without Kayla": just the episodes you're allowed to watch on your own that you haven't yet.
  const [only, setOnly] = useState<Company | null>(null);
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(prefKey) ?? "null");
      if (v) {
        setOnlyLeft(Boolean(v.onlyLeft));
        setHideFiller(Boolean(v.hideFiller));
        setOnly(v.only === "alone" || v.only === "together" ? v.only : null);
      }
    } catch {}
  }, [prefKey]);
  const setFilter = (next: { onlyLeft: boolean; hideFiller: boolean; only?: Company | null }) => {
    setOnlyLeft(next.onlyLeft);
    setHideFiller(next.hideFiller);
    setOnly(next.only ?? null);
    try {
      localStorage.setItem(prefKey, JSON.stringify(next));
    } catch {}
  };
  const solo = withName ? only : null;
  const visible = (e: EpisodeView) =>
    (!onlyLeft || (e.state === "unwatched" && e.rating == null && !isUnaired(e))) &&
    !(hideFiller && e.filler && e.state !== "watched") &&
    (!solo || (companyOf(e, def) === solo && e.state === "unwatched" && !isUnaired(e)));
  const filtering = onlyLeft || hideFiller || Boolean(solo);
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const toast = useToast();

  const { ordered, progress, pointer, avg, maxCols } = useMemo(() => {
    const ordered = orderedSegments(segments);
    const eps = allEpisodes(segments);
    return {
      ordered,
      progress: computeProgress(eps, { ignoreFiller }),
      pointer: activePointer(segments, { ignoreFiller }),
      avg: episodeAverage(eps),
      maxCols: Math.max(0, ...ordered.map((s) => s.episodes.length)),
    };
  }, [segments, ignoreFiller]);
  const nextId = pointer.nextEpisode?.id;
  // Watch order, for keyboard movement, ranges and "watched up to here".
  const flat: Flat[] = useMemo(() => ordered.flatMap((seg) => sortedEpisodes(seg).map((ep) => ({ seg, ep }))), [ordered]);
  const indexOf = useMemo(() => new Map(flat.map((f, i) => [f.ep.id, i])), [flat]);
  const activeId = focusId ?? nextId ?? flat[0]?.ep.id ?? null;
  // The next episode you can watch on your own, and how many are waiting.
  const left = useMemo(() => {
    const out: Record<Company, Flat[]> = { together: [], alone: [] };
    if (withName) for (const f of flat) if (f.ep.state === "unwatched" && !isUnaired(f.ep)) out[companyOf(f.ep, def)].push(f);
    return out;
  }, [flat, withName, def]);
  const anyMarked = useMemo(() => (withName ? flat.some((f) => isException(f.ep, def)) : false), [flat, withName, def]);
  const changeDefault = async (next: Company) => {
    if (next === def) return;
    const prev = def;
    setDef(next);
    try {
      await api(`/api/media/${mediaId}/company`, { method: "PATCH", body: { watchDefault: next } });
    } catch (e) {
      setDef(prev);
      toast.push("error", `Not saved: ${(e as Error).message}`);
    }
  };

  useEffect(() => {
    // Scroll to the targeted episode (from the Currently Watching strip).
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView({ block: "center", inline: "center" });
  }, []);

  const updateEp = (segId: number, epId: number, fn: (e: EpisodeView) => EpisodeView) =>
    setSegments((ss) => ss.map((s) => (s.id !== segId ? s : { ...s, episodes: s.episodes.map((e) => (e.id === epId ? fn(e) : e)) })));

  const setBusyFor = (id: number, on: boolean) =>
    setBusy((b) => {
      const n = new Set(b);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  const save = async (ep: EpisodeView, patch: AssessmentPatch) => {
    updateEp(ep.segmentId, ep.id, (e) => ({ ...e, ...resolveAssessment(e, patch) }));
    setBusyFor(ep.id, true);
    try {
      const r = await api<{ episode: EpisodeView }>(`/api/media/${mediaId}/episodes/${ep.id}`, { method: "PATCH", body: patch });
      updateEp(ep.segmentId, ep.id, () => r.episode);
    } catch (e) {
      updateEp(ep.segmentId, ep.id, () => ep); // roll back: never show an unsaved rating as saved
      toast.push("error", `Not saved: ${(e as Error).message}`);
    } finally {
      setBusyFor(ep.id, false);
    }
  };

  const bulkIds = async (ids: number[], action: BulkAssessAction, rating: number | undefined, label: string, undo?: () => void) => {
    if (!ids.length) return;
    try {
      const r = await api<{ segments: SegmentView[] }>(`/api/media/${mediaId}/episodes/bulk`, { body: { episodeIds: ids, action, rating } });
      setSegments(r.segments);
      toast.push("ok", label, undo ? { label: "Undo", run: undo } : undefined);
    } catch (e) {
      toast.push("error", `Not saved: ${(e as Error).message}`);
    }
  };
  const bulk = (seg: SegmentView, action: BulkAssessAction, rating?: number) => bulkIds(seg.episodes.map((e) => e.id), action, rating, `${seg.label} updated.`);

  /** Mark every earlier episode (in watch order) that isn't watched or skipped as watched. */
  const watchedUpTo = (epId: number) => {
    const i = indexOf.get(epId) ?? -1;
    const ids = flat.slice(0, i + 1).filter((f) => f.ep.state === "unwatched").map((f) => f.ep.id);
    bulkIds(ids, "watched", undefined, ids.length ? `Marked ${ids.length} episode${ids.length === 1 ? "" : "s"} watched.` : "Already watched.");
  };

  /*
   * Drag to fill: press on a rated episode and drag across others to give them the same rating,
   * like a spreadsheet's fill handle. With a mouse it starts once you move; on a touch screen,
   * hold for a moment first (so scrolling still works). It covers the run of episodes, in watch
   * order, between where you started and where you are; episodes not out yet are left alone.
   */
  const fill = useRef<{ from: number; rating: number; x: number; y: number; on: boolean; hits: number[]; timer: ReturnType<typeof setTimeout> | null; touch: boolean } | null>(null);
  const suppressClick = useRef(false);
  const paint = (ids: number[]) => {
    document.querySelectorAll(".cell.fill-hit, .cell.fill-src").forEach((el) => el.classList.remove("fill-hit", "fill-src"));
    const f = fill.current;
    if (!f) return;
    document.getElementById(`ep-${f.from}`)?.classList.add("fill-src");
    for (const id of ids) document.getElementById(`ep-${id}`)?.classList.add("fill-hit");
  };
  const fillTo = (epId: number) => {
    const f = fill.current;
    if (!f) return;
    const [i, j] = [indexOf.get(f.from) ?? 0, indexOf.get(epId) ?? 0].sort((a, b) => a - b);
    f.hits = flat
      .slice(i, j + 1)
      .filter((x) => x.ep.id !== f.from && !isUnaired(x.ep) && document.getElementById(`ep-${x.ep.id}`))
      .map((x) => x.ep.id);
    paint(f.hits);
  };
  const endFill = (commit: boolean) => {
    const f = fill.current;
    if (!f) return;
    if (f.timer) clearTimeout(f.timer);
    fill.current = null;
    paint([]);
    document.body.classList.remove("filling");
    if (!f.on) return;
    suppressClick.current = true;
    setTimeout(() => (suppressClick.current = false), 50);
    const ids = f.hits.filter((id) => flat[indexOf.get(id) ?? -1]?.ep.rating !== f.rating);
    if (!commit || !ids.length) return;
    // what they were before, so Undo puts each one back
    const before = ids.map((id) => flat[indexOf.get(id) ?? -1]?.ep).filter((ep): ep is EpisodeView => Boolean(ep));
    const undo = () => {
      for (const ep of before) {
        const now = flat.find((x) => x.ep.id === ep.id)?.ep ?? ep;
        void save({ ...now, rating: f.rating, state: "watched" }, { rating: ep.rating, state: ep.state });
      }
    };
    bulkIds(ids, "rate", f.rating, `Gave ${ids.length} more episode${ids.length === 1 ? "" : "s"} ★ ${formatScore(f.rating)}.`, undo);
  };
  const startFill = () => {
    const f = fill.current;
    if (!f || f.on) return;
    f.on = true;
    document.body.classList.add("filling");
    setOpen(null);
    paint([]);
  };
  const onFillDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>(".cell[data-ep]");
    const id = Number(el?.dataset.ep);
    const f0 = id ? flat[indexOf.get(id) ?? -1] : undefined;
    if (!f0 || f0.ep.rating == null) return;
    const touch = e.pointerType === "touch";
    fill.current = { from: id, rating: f0.ep.rating, x: e.clientX, y: e.clientY, on: false, hits: [], timer: null, touch };
    if (touch) fill.current.timer = setTimeout(() => {
      startFill();
      navigator.vibrate?.(15);
    }, 380);
  };
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const f = fill.current;
      if (!f) return;
      const far = Math.hypot(e.clientX - f.x, e.clientY - f.y) > 6;
      if (!f.on) {
        if (!far) return;
        if (f.touch) return endFill(false); // moved before the hold: it's a scroll
        startFill();
      }
      const id = Number((document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>(".cell[data-ep]")?.dataset.ep);
      if (id) fillTo(id);
    };
    const up = () => endFill(true);
    const cancel = () => endFill(false);
    // while filling on a touch screen, the finger paints instead of scrolling the page
    const touchMove = (e: TouchEvent) => fill.current?.on && e.preventDefault();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && endFill(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("touchmove", touchMove, { passive: false });
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("touchmove", touchMove);
      window.removeEventListener("keydown", esc);
    };
  });

  /** The episodes an action applies to: the selection when the focused cell is in it, else just that cell. */
  const targetsFor = (epId: number): number[] => (selection.has(epId) && selection.size > 1 ? [...selection] : [epId]);

  const apply = (epId: number, patch: AssessmentPatch, advance: boolean) => {
    const ids = targetsFor(epId);
    if (ids.length > 1) {
      const action: BulkAssessAction | null =
        patch.rating != null ? "rate" : patch.filler === true ? "filler_on" : patch.filler === false ? "filler_off" : patch.favorite === true ? "favorite_on" : patch.favorite === false ? "favorite_off" : patch.company === "alone" ? "company_alone" : patch.company === "together" ? "company_together" : patch.company === null ? "company_default" : patch.state ?? null;
      if (action) bulkIds(ids, action, patch.rating ?? undefined, `Updated ${ids.length} episodes.`);
      setSelection(new Set());
      return;
    }
    const f = flat[indexOf.get(epId) ?? -1];
    if (!f) return;
    save(f.ep, patch);
    if (advance) moveFocus(epId, 1);
  };

  const focusCell = (id: number | undefined) => {
    if (id == null) return;
    setFocusId(id);
    requestAnimationFrame(() => document.getElementById(`ep-${id}`)?.focus());
  };

  const moveFocus = (fromId: number, step: number) => focusCell(flat[Math.min(flat.length - 1, Math.max(0, (indexOf.get(fromId) ?? 0) + step))]?.ep.id);

  /** Up/down in the grid: same episode number in the previous/next season, clamped to its length. */
  const moveRow = (fromId: number, dir: number) => {
    const f = flat[indexOf.get(fromId) ?? -1];
    if (!f) return;
    const r = ordered.findIndex((s) => s.id === f.seg.id) + dir;
    const target = ordered[r];
    if (!target) return;
    const eps = sortedEpisodes(target);
    const col = sortedEpisodes(f.seg).findIndex((e) => e.id === fromId);
    focusCell(eps[Math.min(col, eps.length - 1)]?.id);
  };

  const commitTyped = (epId: number, rating: number) => {
    if (typed.current) clearTimeout(typed.current.timer);
    typed.current = null;
    if (rating >= 0.5 && rating <= 5) apply(epId, { rating }, true);
  };

  const onCellKey = (e: React.KeyboardEvent) => {
    const id = Number((e.target as HTMLElement).dataset?.ep);
    if (!id || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    const pending = typed.current;
    if (/^[0-5]$/.test(k)) {
      e.preventDefault();
      const d = Number(k);
      if (pending && d === 5 && pending.digit < 5) return commitTyped(id, pending.digit + 0.5);
      if (pending) commitTyped(id, pending.digit);
      if (d === 5) return commitTyped(id, 5);
      const timer = setTimeout(() => commitTyped(id, d), HALF_WINDOW_MS);
      typed.current = { digit: d, timer };
      return;
    }
    if ((k === "." || k === ",") && pending) {
      e.preventDefault();
      return commitTyped(id, pending.digit + 0.5);
    }
    const map: Record<string, () => void> = {
      ArrowRight: () => moveFocus(id, 1),
      ArrowLeft: () => moveFocus(id, -1),
      ArrowDown: () => (view === "grid" ? moveRow(id, 1) : moveFocus(id, 1)),
      ArrowUp: () => (view === "grid" ? moveRow(id, -1) : moveFocus(id, -1)),
      Home: () => focusCell(flat[0]?.ep.id),
      End: () => focusCell(flat[flat.length - 1]?.ep.id),
      w: () => apply(id, { state: "watched", rating: null }, true),
      s: () => apply(id, { state: "skipped" }, true),
      x: () => apply(id, { state: "skipped" }, true),
      f: () => {
        const ep = flat[indexOf.get(id) ?? -1]?.ep;
        if (ep) apply(id, { filler: !ep.filler }, false);
      },
      u: () => watchedUpTo(id),
      // O: okay to watch on your own (only when you watch this with someone)
      o: () => {
        const ep = flat[indexOf.get(id) ?? -1]?.ep;
        // flip it the other way from the show's default, or back to following the show
        if (ep && withName) apply(id, { company: isException(ep, def) ? null : def === "together" ? "alone" : "together" }, false);
      },
      // ★ favourite: * (or H for heart)
      "*": () => {
        const ep = flat[indexOf.get(id) ?? -1]?.ep;
        if (ep) apply(id, { favorite: !ep.favorite }, false);
      },
      h: () => {
        const ep = flat[indexOf.get(id) ?? -1]?.ep;
        if (ep) apply(id, { favorite: !ep.favorite }, false);
      },
      Backspace: () => apply(id, { state: "unwatched" }, false),
      Delete: () => apply(id, { state: "unwatched" }, false),
      Escape: () => setSelection(new Set()),
    };
    const fn = map[k] ?? map[k.toLowerCase()];
    if (!fn) return;
    e.preventDefault();
    if (e.shiftKey && k.startsWith("Arrow")) {
      // Shift+arrows grow the selection.
      const before = id;
      fn();
      requestAnimationFrame(() => {
        const now = Number((document.activeElement as HTMLElement | null)?.dataset?.ep);
        if (now) selectRange(anchor.current ?? before, now);
      });
      return;
    }
    fn();
  };

  const selectRange = (a: number, b: number) => {
    const [i, j] = [indexOf.get(a) ?? 0, indexOf.get(b) ?? 0].sort((x, y) => x - y);
    anchor.current = a;
    setSelection(new Set(flat.slice(i, j + 1).map((f) => f.ep.id)));
  };

  const onOpen = useCallback<OnOpen>(
    (seg, ep, el, ev) => {
      if (suppressClick.current) return;
      setFocusId(ep.id);
      if (ev.shiftKey && anchor.current != null) {
        selectRange(anchor.current, ep.id);
        return;
      }
      if (ev.metaKey || ev.ctrlKey) {
        setSelection((cur) => {
          const n = new Set(cur);
          if (!n.delete(ep.id)) n.add(ep.id);
          return n;
        });
        anchor.current = ep.id;
        return;
      }
      anchor.current = ep.id;
      if (!selection.has(ep.id)) setSelection(new Set());
      setOpen({ segId: seg.id, epId: ep.id, rect: el.getBoundingClientRect() });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection, flat, indexOf],
  );
  const onFocusCell = useCallback((id: number) => setFocusId(id), []);
  const narrow = useNarrow();
  /** Open the editor on the episode before or after this one. Returns false at either end. */
  const step = (fromId: number, dir: 1 | -1, skipUnaired: boolean) => {
    const i = indexOf.get(fromId) ?? -1;
    const rest = dir > 0 ? flat.slice(i + 1) : flat.slice(0, Math.max(0, i)).reverse();
    const n = rest.find((f) => visible(f.ep) && (!skipUnaired || !isUnaired(f.ep)));
    if (!n) return false;
    const el = document.getElementById(`ep-${n.ep.id}`);
    el?.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
    setOpen({ segId: n.seg.id, epId: n.ep.id, rect: el?.getBoundingClientRect() ?? open!.rect });
    return true;
  };
  const onClose = useCallback(() => {
    setOpen((o) => {
      if (o) requestAnimationFrame(() => document.getElementById(`ep-${o.epId}`)?.focus());
      return null;
    });
  }, []);

  if (!segments.length) {
    return (
      <div className="empty-state">
        <p>No seasons yet. Use Edit seasons above to add seasons, cours or specials, then rate episodes here.</p>
      </div>
    );
  }

  const openSeg = open && segments.find((s) => s.id === open.segId);
  const openEp = openSeg && openSeg.episodes.find((e) => e.id === open.epId);
  const cell = (s: SegmentView, e: EpisodeView) => (
    <EpisodeCell seg={s} ep={e} isNext={nextId === e.id} busy={busy.has(e.id)} selected={selection.has(e.id)} focusable={activeId === e.id} withName={withName} def={def} onOpen={onOpen} onFocusCell={onFocusCell} />
  );
  const current = view === "grid" ? null : ordered.find((x) => x.id === view);

  // 🎉 The moment you finish a show (not when you open one that's already finished).
  const lastPercent = useRef(progress.percent);
  const [celebrate, setCelebrate] = useState(false);
  useEffect(() => {
    const was = lastPercent.current;
    lastPercent.current = progress.percent;
    if (was < 100 && progress.percent >= 100 && progress.denominator > 0) {
      burstConfetti();
      setCelebrate(true);
      const t = setTimeout(() => setCelebrate(false), 5200);
      return () => clearTimeout(t);
    }
  }, [progress.percent, progress.denominator]);

  const shownRows = ordered.map((s) => ({ s, eps: sortedEpisodes(s).filter(visible) })).filter((r) => !filtering || r.eps.length > 0);
  const gridCols = filtering ? Math.max(0, ...shownRows.map((r) => r.eps.length)) : maxCols;

  return (
    <div className="stack">
      {celebrate && (
        <div className="celebrate" role="status" aria-live="polite">
          <span className="celebrate-emoji" aria-hidden="true">🎉</span>
          <div>
            <b>{title ? `You finished ${title}!` : "You finished it!"}</b>
            <span>
              {progress.watched} {progress.watched === 1 ? "episode" : "episodes"}
              {avg != null ? ` · your average ★ ${avg.toFixed(2)}` : ""}
            </span>
          </div>
          <button type="button" className="btn small ghost" onClick={() => setCelebrate(false)} aria-label="Close">✕</button>
        </div>
      )}
      <ProgressBar p={progress} big />
      <div className="stat-row">
        <div className="stat"><span className="v">{avg != null ? avg.toFixed(2) : "–"}</span><span className="k">Episode average (calculated)</span></div>
        <div className="stat"><span className="v">{progress.rated}</span><span className="k">Episodes rated</span></div>
        {pointer.nextEpisode && pointer.segment ? (
          <button type="button" className="stat stat-btn" onClick={() => focusCell(pointer.nextEpisode!.id)} title="Go to the next episode">
            <span className="v">{episodeCode(pointer.segment, pointer.nextEpisode)}</span>
            <span className="k">Up next · rate it</span>
          </button>
        ) : (
          <div className="stat">
            <span className="v">{pointer.caughtUp ? "Caught up" : "–"}</span>
            <span className="k">Up next</span>
          </div>
        )}
        {withName && (["together", "alone"] as const).filter((c) => c !== def || anyMarked).map((c) => {
          const n = left[c][0];
          const k = c === "alone" ? "On your own" : `With ${withName}`;
          return n ? (
            <button key={c} type="button" className={`stat stat-btn company-stat ${c}`} onClick={() => focusCell(n.ep.id)} title={`The next episode to watch ${c === "alone" ? "on your own" : `with ${withName}`}`}>
              <span className="v">{episodeCode(n.seg, n.ep)}</span>
              <span className="k">Next · {k} · {left[c].length} left</span>
            </button>
          ) : (
            <div key={c} className={`stat company-stat ${c}`}>
              <span className="v">None left</span>
              <span className="k">{k}</span>
            </div>
          );
        })}
      </div>

      {withName && (
        <div className="company-default">
          <span>Usually watched</span>
          <span className="mini-seg" role="group" aria-label="Usually watched">
            <button type="button" aria-pressed={def === "together"} onClick={() => changeDefault("together")}>With {withName}</button>
            <button type="button" aria-pressed={def === "alone"} onClick={() => changeDefault("alone")}>On your own</button>
          </span>
          <span className="hint">
            {def === "together" ? <>Mark the episodes you can watch without {withName} (<kbd>O</kbd>, or click one).</> : <>Mark the episodes to save for {withName} (<kbd>O</kbd>, or click one).</>}
          </span>
        </div>
      )}

      <div className="chips ep-filter" role="group" aria-label="Show episodes">
        <button type="button" className="chip" aria-pressed={!onlyLeft && !solo} onClick={() => setFilter({ onlyLeft: false, hideFiller })}>All episodes</button>
        <button type="button" className="chip" aria-pressed={onlyLeft} onClick={() => setFilter({ onlyLeft: true, hideFiller })}>
          Unwatched{progress.remaining > 0 ? ` · ${progress.remaining}` : ""}
        </button>
        {segments.some((s) => s.episodes.some((e) => e.filler)) && (
          <button type="button" className="chip" aria-pressed={hideFiller} onClick={() => setFilter({ onlyLeft, hideFiller: !hideFiller })}>
            {hideFiller ? "Filler hidden" : "Hide filler"}
          </button>
        )}
        {withName &&
          (["together", "alone"] as const).map((c) => (
            <button key={c} type="button" className={`chip company-chip ${c}`} aria-pressed={solo === c} onClick={() => setFilter({ onlyLeft: false, hideFiller, only: solo === c ? null : c })}>
              {c === "alone" ? "On your own" : `With ${withName}`}{left[c].length ? ` · ${left[c].length}` : ""}
            </button>
          ))}
      </div>

      <div className="segment-tabs" role="tablist" aria-label="Seasons">
        <button role="tab" className="chip" aria-selected={view === "grid"} aria-pressed={view === "grid"} onClick={() => setView("grid")}>All seasons</button>
        {ordered.map((s) => (
          <button key={s.id} role="tab" className="chip" aria-selected={view === s.id} aria-pressed={view === s.id} onClick={() => setView(s.id)}>
            {s.label}
          </button>
        ))}
      </div>

      <p className="hint touch-hint">Tap an episode to rate it; the sheet moves on to the next one as you go. Hold a rated episode, then drag across others to copy its rating.</p>
      <p className="hint keys-hint">
        Click an episode, or use the arrow keys, then type a rating: <kbd>4</kbd> = 4, <kbd>4</kbd><kbd>5</kbd> = 4.5. It saves and moves to the next one.{" "}
        <kbd>W</kbd> watched · <kbd>S</kbd> skip · <kbd>F</kbd> filler · <kbd>*</kbd> favourite · <kbd>U</kbd> watched up to here{withName ? <> · <kbd>O</kbd> {def === "together" ? "on your own" : `with ${withName}`}</> : null} · <kbd>⌫</kbd> clear. Shift-click to select a run of episodes. Drag a rated episode across others to give them the same rating (on a phone, hold it first).
      </p>

      {selection.size > 1 && (
        <div className="bulkbar" role="region" aria-label="Selected episodes">
          <strong>{selection.size} episodes selected</strong>
          <span className="hint" style={{ color: "inherit" }}>Type a rating, or:</span>
          <button className="btn small" onClick={() => apply([...selection][0], { state: "watched" }, false)}>Watched</button>
          <button className="btn small" onClick={() => apply([...selection][0], { state: "skipped" }, false)}>Skip</button>
          <button className="btn small" onClick={() => apply([...selection][0], { filler: true }, false)}>Filler</button>
          <button className="btn small" onClick={() => apply([...selection][0], { favorite: true }, false)}>★ Favourite</button>
          {withName && <button className="btn small" onClick={() => apply([...selection][0], { company: "together" }, false)}>With {withName}</button>}
          {withName && <button className="btn small" onClick={() => apply([...selection][0], { company: "alone" }, false)}>On your own</button>}
          {withName && anyMarked && <button className="btn small ghost" onClick={() => apply([...selection][0], { company: null }, false)}>Follow the show</button>}
          <button className="btn small" onClick={() => apply([...selection][0], { state: "unwatched" }, false)}>Not watched</button>
          <button className="btn small" onClick={() => setSelection(new Set())}>Clear selection</button>
        </div>
      )}

      {filtering && !current && shownRows.length === 0 && (
        <p className="notice">{solo ? (solo === "alone" ? `Nothing left to watch on your own.` : `Nothing left to watch with ${withName}.`) : onlyLeft ? (progress.remaining > 0 ? "Nothing left with these filters." : "All caught up: nothing left to watch that's out.") : "No episodes to show."}</p>
      )}
      {current ? (
        <div onKeyDown={onCellKey} onPointerDown={onFillDown} onContextMenu={(e) => fill.current?.touch && e.preventDefault()}>
          <SeasonList seg={current} cell={cell} ignoreFiller={ignoreFiller} visible={visible} withName={withName} def={def} onBulk={(action, rating) => bulk(current, action, rating)} />
        </div>
      ) : (
        <div className="heatmap-wrap" onKeyDown={onCellKey} onPointerDown={onFillDown} onContextMenu={(e) => fill.current?.touch && e.preventDefault()} aria-label="Episode ratings grid. Scroll sideways for more episodes.">
          <table className="heatmap">
            <thead>
              <tr>
                <th scope="col"><span className="visually-hidden">Season</span></th>
                {Array.from({ length: gridCols }, (_, i) => (
                  <th key={i} scope="col">{filtering ? "" : i + 1}</th>
                ))}
                <th scope="col"><span className="visually-hidden">Average</span></th>
              </tr>
            </thead>
            <tbody>
              {shownRows.map(({ s, eps }, idx) => {
                const prev = shownRows[idx - 1]?.s;
                const sameSeason = prev && s.seasonNumber != null && prev.seasonNumber === s.seasonNumber;
                const segAvg = episodeAverage(s.episodes);
                return (
                  <tr key={s.id} id={`seg-${s.id}`} className={idx > 0 && !sameSeason ? "sep" : undefined}>
                    <th scope="row" className="row-h">{s.label}</th>
                    {eps.map((e) => (
                      <td key={e.id}>
                        {filtering ? (
                          <div className="cell-num">
                            {cell(s, e)}
                            <small>{e.number}</small>
                          </div>
                        ) : (
                          cell(s, e)
                        )}
                      </td>
                    ))}
                    {Array.from({ length: gridCols - eps.length }, (_, i) => (
                      <td key={`pad${i}`} className="pad" aria-hidden="true" />
                    ))}
                    <td className="avg-cell">{segAvg != null ? `avg ${segAvg.toFixed(2)}` : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {narrow ? (
        <details className="legend-fold">
          <summary>What the colours mean</summary>
          <Legend withName={withName} def={def} />
        </details>
      ) : (
        <Legend withName={withName} def={def} />
      )}

      {openSeg && openEp && (
        <EpisodeEditor
          seg={openSeg}
          ep={openEp}
          withName={withName}
          def={def}
          rect={open.rect}
          sheet={narrow}
          onClose={onClose}
          onStep={(dir) => step(openEp.id, dir, false)}
          onSave={(p, close) => {
            apply(openEp.id, p, false);
            if (!close) return;
            // On a phone, rating one episode moves straight on to the next, like typing does on a keyboard.
            const rated = p.rating != null || p.state === "watched" || p.state === "skipped";
            if (narrow && rated && step(openEp.id, 1, true)) return;
            onClose();
          }}
          onWatchedUpTo={() => {
            watchedUpTo(openEp.id);
            onClose();
          }}
        />
      )}
    </div>
  );
}

/** Single-season view: episode titles plus season-wide quick actions. */
function SeasonList({ seg, cell, onBulk, ignoreFiller, visible = () => true, withName, def = "together" }: { withName?: string | null; def?: Company; seg: SegmentView; cell: (s: SegmentView, e: EpisodeView) => React.ReactNode; onBulk: (action: BulkAssessAction, rating?: number) => void; ignoreFiller?: boolean; visible?: (e: EpisodeView) => boolean }) {
  const p = computeProgress(seg.episodes, { ignoreFiller });
  const avg = episodeAverage(seg.episodes);
  return (
    <div className="stack tight" id={`seg-${seg.id}`}>
      <div className="toolbar">
        <span className="hint push-right">
          {p.watched}/{p.denominator} watched{avg != null ? ` · average ${avg.toFixed(2)}` : ""}
        </span>
        <button className="btn small" onClick={() => onBulk("watched")}>Mark all watched</button>
        <QuickRate onRate={(r) => onBulk("rate_unrated", r)} />
        <button className="btn small" onClick={() => onBulk("skipped")}>Skip season</button>
        <button className="btn small ghost" onClick={() => confirm(`Reset every episode in ${seg.label} to not watched? Ratings in this season will be cleared.`) && onBulk("unwatched")}>
          Reset
        </button>
      </div>
      <div className="ep-list">
        {sortedEpisodes(seg).filter(visible).map((e) => (
          <div className="ep-row" key={e.id}>
            {cell(seg, e)}
            <div className="t">
              <strong>{e.number}. {e.title ?? `Episode ${e.number}`}</strong>
              <span>{[e.airDate, e.filler && "Filler", withName && isException(e, def) && (companyOf(e, def) === "alone" ? "On your own" : `With ${withName}`), e.state === "skipped" && "Skipped"].filter(Boolean).join(" · ")}</span>
            </div>
            <span className="hint">{episodeCode(seg, e)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function QuickRate({ onRate }: { onRate: (r: number) => void }) {
  const [v, setV] = useState("");
  return (
    <span className="toolbar" style={{ gap: 4 }}>
      <label>
        <span className="visually-hidden">Rating for unrated episodes</span>
        <select className="select small" value={v} onChange={(e) => setV(e.target.value)}>
          <option value="">Rate unrated…</option>
          {RATING_STEPS.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
      </label>
      <button className="btn small" disabled={!v} onClick={() => { onRate(Number(v)); setV(""); }}>Apply</button>
    </span>
  );
}

function EpisodeEditor({ seg, ep, rect, sheet, onClose, onStep, onSave, onWatchedUpTo, withName, def = "together" }: { withName?: string | null; def?: Company; seg: SegmentView; ep: EpisodeView; rect: DOMRect; /** Phone: a sheet along the bottom instead of a popover. */ sheet: boolean; onClose: () => void; onStep: (dir: 1 | -1) => void; onSave: (p: AssessmentPatch, close: boolean) => void; onWatchedUpTo: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // no focus jump on phones: it would scroll the page and can pop the keyboard
    if (!sheet) ref.current?.querySelector<HTMLButtonElement>("button[aria-pressed='true'], .rate-grid button")?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onClose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [onClose, sheet]);
  const width = Math.min(360, window.innerWidth - 24);
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
  const style: React.CSSProperties | undefined = sheet ? undefined : rect.bottom + 330 < window.innerHeight ? { left, top: rect.bottom + 8 } : { left, bottom: window.innerHeight - rect.top + 8 };
  const choice = (label: string, pressed: boolean, patch: AssessmentPatch) => (
    <button className="btn small" aria-pressed={pressed} onClick={() => onSave(patch, true)}>{label}</button>
  );
  return (
    <>
    {sheet && <div className="pop-bg" aria-hidden="true" />}
    <div className={sheet ? "pop sheet" : "pop"} ref={ref} style={style} role="dialog" aria-label={`Edit ${episodeCode(seg, ep)}`}>
      <div className="pop-head">
        {sheet && <button type="button" className="pop-step" onClick={() => onStep(-1)} aria-label="Previous episode">‹</button>}
        <div>
          <h3>{episodeCode(seg, ep)}{ep.title ? `: ${ep.title}` : ""}</h3>
          <p className="hint">{seg.label}{ep.airDate ? ` · aired ${ep.airDate}` : ""}</p>
        </div>
        {sheet && <button type="button" className="pop-step" onClick={() => onStep(1)} aria-label="Next episode">›</button>}
        {sheet && <button type="button" className="btn small pop-done" onClick={onClose}>Done</button>}
      </div>
      <div className="rate-grid" role="group" aria-label="Rating">
        {RATING_STEPS.map((r) => (
          <button key={r} className={`cell ${ratingBand(r).key}`} aria-pressed={ep.rating === r} aria-label={`${r} stars`} onClick={() => onSave({ rating: r }, true)}>
            {formatScore(r)}
          </button>
        ))}
      </div>
      <div className="pop-actions">
        {choice("Watched, no rating", ep.state === "watched" && ep.rating == null, { state: "watched", rating: null })}
        {choice("Skip (N/A)", ep.state === "skipped", { state: "skipped" })}
        {choice("Not watched", ep.state === "unwatched", { state: "unwatched" })}
        <button className="btn small" onClick={onWatchedUpTo} title="Marks every earlier episode you haven't watched or skipped as watched">Watched up to here</button>
      </div>
      <button type="button" className={`fav-toggle${ep.favorite ? " on" : ""}`} aria-pressed={Boolean(ep.favorite)} onClick={() => onSave({ favorite: !ep.favorite }, false)}>
        <span aria-hidden="true">{ep.favorite ? "★" : "☆"}</span> {ep.favorite ? "One of your favourite episodes" : "Mark as a favourite episode"}
      </button>
      <label className="check">
        <input type="checkbox" checked={ep.filler} onChange={(e) => onSave({ filler: e.target.checked }, false)} />
        Filler episode (keeps the rating)
      </label>
      {withName && (
        <div className="company-pick" role="group" aria-label="Who to watch it with">
          <span>Watch it</span>
          <span className="mini-seg">
            <button type="button" aria-pressed={companyOf(ep, def) === "together"} onClick={() => onSave({ company: def === "together" ? null : "together" }, false)}>With {withName}</button>
            <button type="button" aria-pressed={companyOf(ep, def) === "alone"} onClick={() => onSave({ company: def === "alone" ? null : "alone" }, false)}>On your own</button>
          </span>
        </div>
      )}
      {sheet && <p className="hint pop-tip">Tap a rating and it moves on to the next episode.</p>}
    </div>
    </>
  );
}

function Legend({ withName, def = "together" }: { withName?: string | null; def?: Company }) {
  return (
    <div className="legend" aria-label="Legend">
      {RATING_BANDS.map((b) => (
        <span className="sw" key={b.key}>
          <span className={`cell ${b.key}`} aria-hidden="true">{b.min === 0 ? "1" : formatScore(b.min)}</span>
          {b.label}
        </span>
      ))}
      <span className="sw"><span className="cell watched" aria-hidden="true">✓</span>Watched, no rating</span>
      <span className="sw"><span className="cell unwatched" aria-hidden="true">?</span>Not watched yet</span>
      <span className="sw"><span className="cell skipped" aria-hidden="true">N/A</span>Skipped on purpose</span>
      <span className="sw"><span className="cell unaired" aria-hidden="true">TBA</span>Not out yet (doesn&apos;t count)</span>
      <span className="sw"><span className="cell unwatched filler" aria-hidden="true">?</span>Filler (any state)</span>
      <span className="sw"><span className="cell b5 fav" aria-hidden="true">5</span>Favourite episode</span>
      {withName && (def === "together" ? <span className="sw"><span className="cell unwatched solo" aria-hidden="true">?</span>On your own (without {withName})</span> : <span className="sw"><span className="cell unwatched duo" aria-hidden="true">?</span>Save for {withName}</span>)}
      <span className="sw"><span className="blank" aria-hidden="true" />Blank: no such episode</span>
    </div>
  );
}
