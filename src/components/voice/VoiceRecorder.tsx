"use client";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Sheet } from "@/components/ui/Sheet";
import { useToast } from "@/components/Toasts";

/**
 * The microphone. Nothing listens until you press record, and it keeps listening until you press
 * Stop (pauses in speech, closing the sheet and moving between pages don't end it); there is no
 * listening before you press record. Speech is transcribed by
 * your browser's own recognition (Chrome, Edge and Safari; some send audio to their maker's
 * service to do it). Where it isn't available you can type instead. Audio is kept only if you
 * switch "Keep the audio" on.
 */

type Phase = "idle" | "recording" | "paused" | "done" | "saving";
type Mode = "note" | "review" | "recap";
type Ctx = { media: { id: number; title: string; type: string; posterUrl: string | null } | null; unfinished: boolean };

// The browser's speech recognition (prefixed in Chrome/Safari). Typed loosely: it isn't in TS's DOM lib.
type Rec = { continuous: boolean; interimResults: boolean; lang: string; start(): void; stop(): void; abort(): void; onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null };
const speechCtor = (): (new () => Rec) | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};
const fmt = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** The top-bar button. The recorder itself lives in the root layout (VoiceHost), so it survives navigation. */
export function VoiceButton() {
  return (
    <button className="btn small vc-mic-btn" onClick={() => window.dispatchEvent(new Event("voice:open"))} aria-haspopup="dialog" aria-label="Voice note: record what you watched, read or played">
      <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
      <span>Voice</span>
    </button>
  );
}

/**
 * Mounted once in the root layout. Website-wide rule: a recording only ends when you press Stop.
 * Moving between pages keeps it going (this host never unmounts), and closing the sheet while
 * recording tucks it into a small "Recording" pill instead of stopping it.
 */
export function VoiceHost() {
  const [open, setOpen] = useState(false);
  const [live, setLive] = useState(false);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("voice:open", onOpen);
    return () => window.removeEventListener("voice:open", onOpen);
  }, []);
  return (
    <Sheet open={open} onClose={() => setOpen(false)} title="Voice note">
      {(open || live) && <Recorder open={open} onLive={setLive} onOpen={() => setOpen(true)} onClose={() => setOpen(false)} />}
    </Sheet>
  );
}

function Recorder({ open, onLive, onOpen, onClose }: { open: boolean; onLive: (live: boolean) => void; onOpen: () => void; onClose: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const [phase, setPhase] = useState<Phase>("idle");
  const [mode, setMode] = useState<Mode>("note");
  const [finalText, setFinalText] = useState("");
  const [interim, setInterim] = useState("");
  const [edited, setEdited] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [keepAudio, setKeepAudio] = useState(false);
  const [spoiler, setSpoiler] = useState(false);
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState(false);
  const supported = typeof window !== "undefined" && speechCtor() != null;

  const rec = useRef<Rec | null>(null);
  const wantListening = useRef(false);
  const stream = useRef<MediaStream | null>(null);
  const media = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const audioCtx = useRef<AudioContext | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const raf = useRef<number>(0);
  const clock = useRef<{ started: number; banked: number }>({ started: 0, banked: 0 });
  const startedAt = useRef<string | null>(null);
  const finalRef = useRef("");
  const restartTimer = useRef<number>(0);
  const failures = useRef(0);
  const lastEnd = useRef(0);

  useEffect(() => {
    fetch(`/api/voice?context=${encodeURIComponent(pathname)}`).then((r) => (r.ok ? r.json() : null)).then((c: Ctx | null) => {
      if (!c) return;
      setCtx(c);
      if (c.media && c.unfinished) setSpoiler(true);
    }).catch(() => {});
  }, [pathname]);

  const teardown = useCallback(() => {
    wantListening.current = false;
    window.clearTimeout(restartTimer.current);
    try { rec.current?.abort(); } catch {}
    rec.current = null;
    if (media.current && media.current.state !== "inactive") try { media.current.stop(); } catch {}
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    cancelAnimationFrame(raf.current);
    audioCtx.current?.close().catch(() => {});
    audioCtx.current = null;
  }, []);
  useEffect(() => teardown, [teardown]); // closing the sheet always stops the microphone

  // Timer
  useEffect(() => {
    if (phase !== "recording") return;
    const t = setInterval(() => setElapsed(clock.current.banked + (Date.now() - clock.current.started)), 250);
    return () => clearInterval(t);
  }, [phase]);

  const draw = useCallback(() => {
    const c = canvas.current, a = analyser.current;
    if (!c || !a) return;
    const g = c.getContext("2d")!;
    const data = new Uint8Array(a.frequencyBinCount);
    const bars = 40;
    const loop = () => {
      a.getByteTimeDomainData(data);
      const w = c.width, h = c.height;
      g.clearRect(0, 0, w, h);
      const step = Math.floor(data.length / bars);
      const accent = getComputedStyle(c).color || "#f2a79c";
      g.fillStyle = accent;
      for (let i = 0; i < bars; i++) {
        let peak = 0;
        for (let j = 0; j < step; j++) peak = Math.max(peak, Math.abs(data[i * step + j] - 128));
        const bh = Math.max(3, (peak / 128) * h * 1.6);
        const x = (i * w) / bars + 2;
        g.globalAlpha = 0.35 + Math.min(0.65, peak / 60);
        g.beginPath();
        g.roundRect(x, (h - Math.min(h, bh)) / 2, w / bars - 4, Math.min(h, bh), 3);
        g.fill();
      }
      raf.current = requestAnimationFrame(loop);
    };
    loop();
  }, []);

  const listen = useCallback(() => {
    const C = speechCtor();
    if (!C) return;
    const r = new C();
    r.continuous = true;
    r.interimResults = true;
    r.lang = navigator.language || "en-US";
    let pending = "";
    const commit = (t: string) => {
      const x = t.trim();
      if (x) finalRef.current = `${finalRef.current}${finalRef.current && !/\s$/.test(finalRef.current) ? " " : ""}${x}`;
    };
    r.onresult = (e) => {
      if (failures.current) { failures.current = 0; setError(null); }
      let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) commit(res[0].transcript);
        else live += res[0].transcript;
      }
      pending = live;
      setFinalText(finalRef.current);
      setInterim(live);
    };
    r.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        setError("Speech recognition isn't allowed in this browser. You can type your note instead.");
        wantListening.current = false;
      }
      // anything else (no-speech, network, audio-capture, aborted): onend follows and listening resumes.
      // Repeated failures mean transcription isn't working: say so (recording and retrying continue).
      if (e.error === "network" || e.error === "audio-capture") {
        failures.current++;
        if (failures.current >= 3)
          setError(e.error === "network"
            ? "Transcription can't reach your browser's speech service right now. Still listening and retrying; anything you say before it reconnects may be missed, so you can also type."
            : "The microphone stopped sending sound. Still retrying; check it isn't muted or in use by another app.");
      }
    };
    // Browsers end recognition after a pause or a time limit; keep going until you press Stop.
    r.onend = () => {
      // words still being recognised when the browser cut off are kept, not dropped
      if (pending) commit(pending);
      pending = "";
      setFinalText(finalRef.current);
      setInterim("");
      if (rec.current !== r || !wantListening.current) return;
      // back-to-back ends (a browser refusing to restart) back off a little, then use a fresh recogniser
      const quick = Date.now() - lastEnd.current < 1000;
      lastEnd.current = Date.now();
      window.clearTimeout(restartTimer.current);
      restartTimer.current = window.setTimeout(() => {
        if (rec.current !== r || !wantListening.current) return;
        try {
          if (quick) throw new Error("fresh");
          r.start();
        } catch {
          listen();
        }
      }, quick ? 400 : 60);
    };
    rec.current = r;
    wantListening.current = true;
    try { r.start(); } catch {}
  }, []);

  // Tell the host whether a recording is running (so it stays mounted with the sheet closed).
  useEffect(() => {
    onLive(phase === "recording" || phase === "paused");
  }, [phase, onLive]);
  useEffect(() => () => onLive(false), [onLive]);

  const start = async () => {
    setError(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      stream.current = s;
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ac = new AC();
      audioCtx.current = ac;
      const an = ac.createAnalyser();
      an.fftSize = 1024;
      ac.createMediaStreamSource(s).connect(an);
      analyser.current = an;
      if (keepAudio && typeof MediaRecorder !== "undefined") {
        chunks.current = [];
        const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported?.(t));
        const m = new MediaRecorder(s, type ? { mimeType: type } : undefined);
        m.ondataavailable = (e) => e.data.size && chunks.current.push(e.data);
        m.start(1000);
        media.current = m;
      }
    } catch {
      setError("The microphone isn't available (permission denied or no microphone). You can type your note instead.");
      setTyped(true);
      setPhase("done");
      return;
    }
    startedAt.current = new Date().toISOString();
    clock.current = { started: Date.now(), banked: 0 };
    finalRef.current = "";
    setFinalText("");
    listen();
    setPhase("recording");
    requestAnimationFrame(draw);
  };
  const pause = () => {
    wantListening.current = false;
    try { rec.current?.stop(); } catch {}
    if (media.current?.state === "recording") media.current.pause();
    clock.current.banked += Date.now() - clock.current.started;
    setPhase("paused");
  };
  const resume = () => {
    if (media.current?.state === "paused") media.current.resume();
    clock.current.started = Date.now();
    wantListening.current = true;
    try { rec.current?.start(); } catch { listen(); }
    setPhase("recording");
  };
  const stop = () => {
    if (phase === "recording") clock.current.banked += Date.now() - clock.current.started;
    setElapsed(clock.current.banked);
    wantListening.current = false;
    try { rec.current?.stop(); } catch {}
    const m = media.current;
    if (m && m.state !== "inactive") m.stop();
    stream.current?.getTracks().forEach((t) => t.stop());
    cancelAnimationFrame(raf.current);
    setTimeout(() => setEdited((e) => e ?? (finalRef.current || "")), 400); // last results arrive just after stop
    setPhase("done");
  };

  const text = edited ?? `${finalText}${interim ? ` ${interim}` : ""}`;
  const save = async () => {
    const transcript = (edited ?? finalText).trim();
    const blob = keepAudio && chunks.current.length ? new Blob(chunks.current, { type: chunks.current[0].type || "audio/webm" }) : null;
    if (!transcript && !blob) return setError("There's nothing to save yet: say or type something.");
    setPhase("saving");
    const form = new FormData();
    form.set("meta", JSON.stringify({ transcript, transcriptSource: typed || !supported ? "typed" : "device", mode, durationMs: elapsed || null, language: navigator.language, contextPath: pathname, spoiler, recordedAt: startedAt.current }));
    if (blob) form.set("audio", blob, "voice");
    try {
      const r = await fetch("/api/voice", { method: "POST", body: form });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Couldn't save the note.");
      teardown();
      onClose();
      toast.push("ok", "Saved. Review the suggestions: nothing changes until you approve it.");
      router.push(`/voice/${j.note.id}`);
    } catch (e) {
      setError((e as Error).message);
      setPhase("done");
    }
  };

  const recording = phase === "recording" || phase === "paused";
  const pill =
    !open && recording && typeof document !== "undefined"
      ? createPortal(
          <div className="vc-live-pill" role="status">
            <button type="button" className="vc-live-open" onClick={onOpen} aria-label="Return to the voice note">
              <span className={`vc-live-dot${phase === "paused" ? " paused" : ""}`} aria-hidden="true" />
              {phase === "paused" ? "Paused" : "Recording"} {fmt(elapsed)}
            </button>
            <button type="button" className="vc-live-stop" onClick={() => { stop(); onOpen(); }}>Stop</button>
          </div>,
          document.body,
        )
      : null;
  return (
    <>
    {pill}
    <div className="vc-rec" data-phase={phase}>
      {ctx?.media && (
        <p className="vc-context">
          {ctx.media.posterUrl && <img src={ctx.media.posterUrl} alt="" />}
          <span>About <b>{ctx.media.title}</b>{ctx.unfinished ? " · you haven't finished it" : ""}</span>
        </p>
      )}
      <div className="vc-modes" role="radiogroup" aria-label="What is this?">
        {([["note", "Note"], ["review", "Review"], ["recap", "Daily recap"]] as const).map(([k, l]) => (
          <button key={k} role="radio" aria-checked={mode === k} className={`vc-mode${mode === k ? " on" : ""}`} onClick={() => setMode(k)} disabled={phase === "saving"}>{l}</button>
        ))}
      </div>

      {!typed && phase !== "done" && phase !== "saving" && (
        <div className="vc-stage">
          <div className={`vc-indicator${phase === "recording" ? " live" : ""}`} aria-live="polite">
            <span className="vc-dot" aria-hidden="true" />
            {phase === "idle" ? "Not recording" : phase === "paused" ? "Paused" : "Recording"} <b>{fmt(elapsed)}</b>
          </div>
          <canvas ref={canvas} className="vc-wave" width={560} height={72} aria-hidden="true" />
          <div className="vc-controls">
            {phase === "idle" && (
              <button className="vc-big" onClick={start} aria-label="Start recording">
                <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
              </button>
            )}
            {phase === "recording" && <button className="btn" onClick={pause}>Pause</button>}
            {phase === "paused" && <button className="btn" onClick={resume}>Resume</button>}
            {(phase === "recording" || phase === "paused") && <button className="btn primary" onClick={stop}>Stop</button>}
          </div>
          {phase !== "idle" && <p className="vc-live">{text || <span className="vc-muted">Listening…</span>}</p>}
        </div>
      )}

      {(phase === "done" || phase === "saving" || typed) && (
        <label className="vc-edit">
          <span>{typed || !supported ? "Your note" : "Transcript (edit anything misheard)"}</span>
          <textarea value={edited ?? text} onChange={(e) => setEdited(e.target.value)} rows={7} placeholder="e.g. Finished season two of Severance. The ending was incredible but the middle dragged. Nine out of ten." disabled={phase === "saving"} />
        </label>
      )}
      {phase === "idle" && !typed && (
        <button className="btn small ghost" onClick={() => { setTyped(true); setPhase("done"); }}>Type instead</button>
      )}

      <div className="vc-opts">
        <label className="vc-check"><input type="checkbox" checked={keepAudio} onChange={(e) => setKeepAudio(e.target.checked)} disabled={phase !== "idle"} /> Keep the audio <small>(stored privately with your backups; off by default)</small></label>
        <label className="vc-check"><input type="checkbox" checked={spoiler} onChange={(e) => setSpoiler(e.target.checked)} disabled={phase === "saving"} /> Contains spoilers</label>
      </div>
      {error && <p className="vc-error" role="alert">{error}</p>}
      {(phase === "done" || phase === "saving") && (
        <div className="vc-actions">
          <button className="btn ghost" onClick={() => { teardown(); onClose(); }} disabled={phase === "saving"}>Discard</button>
          <button className="btn primary" onClick={save} disabled={phase === "saving"}>{phase === "saving" ? "Saving…" : "Save & review"}</button>
        </div>
      )}
      <p className="vc-fine">
        {supported ? "Only records while the red light is on. Your browser does the transcription (Chrome and Safari may use Google's or Apple's speech service). Nothing is sent anywhere else, and nothing updates until you approve it." : "Voice transcription isn't available in this browser, so type your note. Nothing updates until you approve it."}
      </p>
    </div>
    </>
  );
}
