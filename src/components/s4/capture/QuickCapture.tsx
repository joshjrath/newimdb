"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { eco } from "@/lib/client/eco";
import { Sheet } from "@/components/ui/Sheet";
import { Poster } from "@/components/Poster";
import { StarInput } from "@/components/StarInput";
import { useToast } from "@/components/Toasts";
import { TitlePicker, type PickedTitle } from "@/components/eco/social/TitlePicker";
import type { CaptureTarget } from "@/lib/s4/track/capture";
import { sendCapture, type CaptureReply } from "./sendCapture";

type Ctx = { today: string; targets: CaptureTarget[]; timers: { sessionId: number; mediaId: number; title: string; startedAt: string | null }[] };
type Picked = { mediaId: number; type: PickedTitle["type"]; title: string; href: string; rating: number | null; status: string | null; watchedBefore: boolean; next: CaptureTarget["next"] };
type Mode = null | "moment" | "note" | "minutes";

/** Shared sender: toast the honest outcome, refresh server data. */
export function useCapture() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const send = useCallback(
    async (action: string, args: Record<string, unknown>) => {
      setBusy(true);
      try {
        const r = await sendCapture(action, args);
        toast.push(r.status === "applied" || r.status === "duplicate" ? "ok" : r.status === "queued" ? "info" : "error", r.message);
        if (r.status === "applied") router.refresh();
        return r;
      } catch (e) {
        toast.push("error", (e as Error).message);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [router, toast],
  );
  return { busy, send };
}

/** One-tap buttons for what's in progress (Home "Quick capture" strip). Server passes the targets. */
export function CaptureStrip({ targets }: { targets: CaptureTarget[] }) {
  const { busy, send } = useCapture();
  const [done, setDone] = useState<Record<number, string>>({});
  const doable = targets.filter((t) => t.next);
  if (!doable.length) return <p className="cmd-pending">Nothing in progress. Use <b>＋ Capture</b> to log a film, a chapter or a moment.</p>;
  return (
    <ul className="cap-strip">
      {doable.map((t) => (
        <li key={t.mediaId}>
          <button
            className="cap-chip"
            disabled={busy}
            onClick={() => send(t.next!.action, t.next!.args).then((r: CaptureReply | null) => r && (r.status === "applied" || r.status === "duplicate") && setDone((d) => ({ ...d, [t.mediaId]: t.next!.label })))}
            aria-label={`${t.next!.action === "capture.session" ? "Start a session of" : "Mark"} ${t.title} ${t.next!.action === "capture.session" ? "" : t.next!.label}${t.next!.action === "capture.nextUnit" ? " read" : t.next!.action === "capture.nextEpisode" ? " watched" : ""}`.trim()}
          >
            <Poster url={t.posterUrl} title={t.title} />
            <span><b>{t.title}</b><small>{done[t.mediaId] ? `✓ ${done[t.mediaId]}` : t.next!.action === "capture.session" ? "▶ Start session" : `✓ ${t.next!.label}`}</small></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Quick Capture: a floating button and a bottom sheet (thumb-reachable on iPhone) that logs the
 * next episode, a film, a chapter, a game session, a rating, a watchlist add, a moment or a note.
 * A film is three taps: Capture → pick it → Log.
 */
export function QuickCapture({ fab = true, label = "Capture", listen = fab }: { fab?: boolean; label?: string; listen?: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    // Only the shell's instance answers the global "open Capture" event (the phone tab bar's
    // Capture button), so inline Capture buttons never open a second sheet.
    if (!listen) return;
    const onOpen = () => setOpen(true);
    // The home-screen shortcut (manifest "Quick capture") opens /?capture=1: open the sheet, then
    // drop the parameter so a refresh doesn't open it again.
    const u = new URL(window.location.href);
    if (u.searchParams.get("capture") === "1") {
      setOpen(true);
      u.searchParams.delete("capture");
      u.searchParams.delete("source");
      window.history.replaceState(window.history.state, "", u.pathname + (u.search || "") + u.hash);
    }
    window.addEventListener("specular:capture", onOpen);
    return () => window.removeEventListener("specular:capture", onOpen);
  }, [listen]);
  return (
    <>
      <button className={fab ? "cap-fab" : "btn small"} onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label="Quick capture: log something">
        <span aria-hidden="true">＋</span> <span className={fab ? "cap-fab-l" : ""}>{label}</span>
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Quick capture">
        {open && <CaptureBody onDone={() => setOpen(false)} />}
      </Sheet>
    </>
  );
}

function CaptureBody({ onDone }: { onDone: () => void }) {
  const { busy, send } = useCapture();
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [mode, setMode] = useState<Mode>(null);
  const [rating, setRating] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [day, setDay] = useState<string>("");

  useEffect(() => {
    eco<Ctx>("capture.context", {}).then((c) => (setCtx(c), setDay(c.today)), (e) => setErr((e as Error).message));
  }, []);
  const pick = (t: PickedTitle) => eco<Picked>("capture.title", { mediaId: t.id }).then((p) => (setPicked(p), setRating(null), setMode(null), setText("")), (e) => setErr((e as Error).message));
  const finish = (r: CaptureReply | null) => {
    if (r && (r.status === "applied" || r.status === "duplicate" || r.status === "queued")) onDone();
  };

  return (
    <div className="cap-body">
      {err && <p className="form-error" role="alert">{err}</p>}
      {!picked && (
        <>
          {ctx && ctx.timers.length > 0 && (
            <ul className="cap-list" aria-label="Running timers">
              {ctx.timers.map((t) => (
                <li key={t.sessionId}><span>⏱ {t.title}</span><button className="btn small primary" disabled={busy} onClick={() => send("capture.session", { mediaId: t.mediaId, op: "finish", sessionId: t.sessionId }).then(finish)}>Stop &amp; save</button></li>
              ))}
            </ul>
          )}
          {ctx && ctx.targets.some((t) => t.next) && (
            <>
              <h3 className="cmd-sub">Next up</h3>
              <ul className="cap-list" aria-label="In progress">
                {ctx.targets.filter((t) => t.next).map((t) => (
                  <li key={t.mediaId}>
                    <span className="cap-t"><Poster url={t.posterUrl} title={t.title} /><span><b>{t.title}</b><small>{t.next!.label}</small></span></span>
                    <button className="btn small primary" disabled={busy} onClick={() => send(t.next!.action, t.next!.args).then(finish)}>{t.next!.action === "capture.session" ? "Start" : "Done ✓"}</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!ctx && !err && <p className="hint">Loading…</p>}
          <h3 className="cmd-sub">Log something else</h3>
          <TitlePicker onPick={pick} label="Find a title in your library" placeholder="Title…" />
          <div className="toolbar">
            <button className="btn small ghost" onClick={() => {
                setPicked({ mediaId: 0, type: "movie", title: "", href: "", rating: null, status: null, watchedBefore: false, next: null });
                setMode("note");
              }}>Just a note</button>
          </div>
        </>
      )}

      {picked && picked.mediaId === 0 && mode === "note" && (
        <form className="cap-form" onSubmit={(e) => (e.preventDefault(), send("capture.note", { text }).then(finish))}>
          <label className="field"><span>Note (saved to your wiki)</span><textarea className="input" rows={4} required maxLength={20000} value={text} onChange={(e) => setText(e.target.value)} autoFocus /></label>
          <div className="toolbar"><button className="btn primary" disabled={busy || !text.trim()}>Save note</button><button type="button" className="btn ghost" onClick={() => setPicked(null)}>Back</button></div>
        </form>
      )}

      {picked && picked.mediaId > 0 && (
        <div className="cap-picked">
          <header className="cap-picked-h"><b>{picked.title}</b><button className="btn small ghost" onClick={() => setPicked(null)}>Change</button></header>

          {picked.type === "movie" && mode === null && (
            <form className="cap-form" onSubmit={(e) => (e.preventDefault(), send("capture.logMovie", { mediaId: picked.mediaId, watchedOn: day || undefined, rating }).then(finish))}>
              <div className="cap-row">
                <label className="field"><span>Watched on</span><input className="input" type="date" value={day} max={ctx?.today} onChange={(e) => setDay(e.target.value)} /></label>
                <StarInput label="Rating (optional)" value={rating} onChange={setRating} />
              </div>
              {picked.watchedBefore && <p className="hint">You've logged this before: this adds a rewatch and keeps your first watch as it is.</p>}
              <button className="btn primary cap-big" disabled={busy}>{picked.watchedBefore ? "Log rewatch" : "Log film"}</button>
            </form>
          )}

          {picked.next && mode === null && picked.type !== "movie" && (
            <button className="btn primary cap-big" disabled={busy} onClick={() => send(picked.next!.action, picked.next!.args).then(finish)}>{picked.next.action === "capture.nextEpisode" ? `Watched ${picked.next.label}` : `Read ${picked.next.label}`}</button>
          )}

          {mode === null && (
            <div className="cap-actions">
              {picked.type === "game" || picked.type === "book" || picked.type === "manga" || picked.type === "comic" ? (
                <>
                  <button className="btn" disabled={busy} onClick={() => send("capture.session", { mediaId: picked.mediaId, op: "start", listen: false }).then(finish)}>▶ Start session</button>
                  <button className="btn" onClick={() => setMode("minutes")}>Log minutes</button>
                </>
              ) : null}
              {picked.type !== "movie" && (
                <span className="cap-rate"><StarInput label={`Rate ${picked.title}`} value={rating ?? picked.rating} onChange={(v) => (setRating(v), send("capture.rate", { mediaId: picked.mediaId, rating: v, baseRating: picked.rating }).then((r) => r?.status === "applied" && setPicked({ ...picked, rating: v })))} /></span>
              )}
              {(!picked.status || picked.status === "plan") && <button className="btn" disabled={busy || picked.status === "plan"} onClick={() => send("capture.watchlist", { mediaId: picked.mediaId }).then(finish)}>{picked.status === "plan" ? "On your list" : "＋ Watchlist"}</button>}
              <button className="btn" onClick={() => setMode("moment")}>★ Moment</button>
              <button className="btn" onClick={() => setMode("note")}>✎ Note</button>
            </div>
          )}

          {mode === "moment" && (
            <form className="cap-form" onSubmit={(e) => (e.preventDefault(), send("capture.moment", { mediaId: picked.mediaId, title: text }).then(finish))}>
              <label className="field"><span>What happened?</span><input className="input" required maxLength={200} value={text} placeholder="e.g. The rooftop duel" onChange={(e) => setText(e.target.value)} autoFocus /></label>
              <div className="toolbar"><button className="btn primary" disabled={busy || !text.trim()}>Save moment</button><button type="button" className="btn ghost" onClick={() => setMode(null)}>Back</button></div>
            </form>
          )}
          {mode === "note" && (
            <form className="cap-form" onSubmit={(e) => (e.preventDefault(), send("capture.note", { mediaId: picked.mediaId, text }).then(finish))}>
              <label className="field"><span>Note on {picked.title}</span><textarea className="input" rows={4} required maxLength={20000} value={text} onChange={(e) => setText(e.target.value)} autoFocus /></label>
              <div className="toolbar"><button className="btn primary" disabled={busy || !text.trim()}>Save note</button><button type="button" className="btn ghost" onClick={() => setMode(null)}>Back</button></div>
            </form>
          )}
          {mode === "minutes" && (
            <form className="cap-form" onSubmit={(e) => (e.preventDefault(), send("capture.session", { mediaId: picked.mediaId, op: "log", durationMin: Number(text) }).then(finish))}>
              <label className="field"><span>Minutes spent</span><input className="input num" type="number" inputMode="numeric" min={1} max={1440} required value={text} onChange={(e) => setText(e.target.value)} autoFocus /></label>
              <div className="toolbar"><button className="btn primary" disabled={busy || !(Number(text) > 0)}>Log time</button><button type="button" className="btn ghost" onClick={() => setMode(null)}>Back</button></div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
