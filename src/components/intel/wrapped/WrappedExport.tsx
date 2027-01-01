"use client";
import { useEffect, useRef, useState } from "react";
import { Sheet } from "@/components/ui/Sheet";

export interface WrappedShare {
  label: string;
  counts: { label: string; value: number }[];
  recorded: string | null;
  estimated: string | null;
  top: { title: string; rating: number | null }[];
  genres: string[];
  busiest: string | null;
  streak: number;
  cinema: number;
  spaces: { name: string; marks: number }[];
  characters: string[];
  franchises: string[];
}

type Opt = "counts" | "time" | "top" | "ratings" | "genres" | "rhythm" | "cinema" | "spaces" | "characters" | "franchises";
const OPTS: { key: Opt; label: string; hint?: string; on: boolean }[] = [
  { key: "counts", label: "What you did (counts)", on: true },
  { key: "time", label: "Time (recorded and estimated, kept apart)", on: true },
  { key: "top", label: "Top titles", on: true },
  { key: "ratings", label: "Your ratings on those titles", hint: "Off by default", on: false },
  { key: "genres", label: "Top genres", on: true },
  { key: "rhythm", label: "Biggest month and longest streak", on: true },
  { key: "cinema", label: "Cinema visits", on: true },
  { key: "spaces", label: "Together space names", hint: "Off by default: names can identify people", on: false },
  { key: "characters", label: "Favourite characters", hint: "Off by default", on: false },
  { key: "franchises", label: "New franchises", on: false },
];

const W = 1080, H = 1350;

/**
 * Save Wrapped as an image. You choose what goes in; private notes, people's names and your
 * space names are never included unless you tick them (notes never are). Drawn locally on a
 * canvas: nothing is uploaded.
 */
export function WrappedExport({ data }: { data: WrappedShare }) {
  const [open, setOpen] = useState(false);
  const [opts, setOpts] = useState<Record<Opt, boolean>>(() => Object.fromEntries(OPTS.map((o) => [o.key, o.on])) as Record<Opt, boolean>);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => canvas.current && draw(canvas.current, data, opts));
    return () => cancelAnimationFrame(id);
  }, [open, opts, data]);

  const save = () => {
    const c = canvas.current;
    if (!c) return;
    draw(c, data, opts);
    c.toBlob((b) => {
      if (!b) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(b);
      a.download = `wrapped-${data.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, "image/png");
  };

  return (
    <>
      <button type="button" className="btn primary" onClick={() => setOpen(true)}>Save as image</button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Save Wrapped as an image">
        <div className="wr-export">
          <fieldset className="wr-export-opts">
            <legend>Include</legend>
            {OPTS.map((o) => (
              <label key={o.key} className="check">
                <input type="checkbox" checked={opts[o.key]} disabled={o.key === "ratings" && !opts.top} onChange={(e) => setOpts({ ...opts, [o.key]: e.target.checked })} />
                <span>{o.label}{o.hint && <small> · {o.hint}</small>}</span>
              </label>
            ))}
            <p className="hint">Never included: private notes, review text, who you watched with, or anything outside {data.label}. The image is made on this device; nothing is uploaded.</p>
          </fieldset>
          <div className="wr-export-preview">
            <canvas ref={canvas} width={W} height={H} role="img" aria-label={`Preview of your ${data.label} image`} />
          </div>
        </div>
        <div className="toolbar">
          <button type="button" className="btn primary" onClick={save}>Download PNG</button>
          <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
        </div>
      </Sheet>
    </>
  );
}

function draw(c: HTMLCanvasElement, d: WrappedShare, o: Record<Opt, boolean>) {
  const g = c.getContext("2d");
  if (!g) return;
  const serif = getComputedStyle(document.documentElement).getPropertyValue("--serif").trim() || "Georgia, serif";
  const sans = getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, "#15131a");
  bg.addColorStop(1, "#07070a");
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  const glow = g.createRadialGradient(W * 0.85, 0, 0, W * 0.85, 0, 700);
  glow.addColorStop(0, "rgba(242,167,156,0.28)");
  glow.addColorStop(1, "rgba(242,167,156,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);

  const P = 80;
  let y = 120;
  g.fillStyle = "#f2a79c";
  g.font = `700 26px ${sans}`;
  g.fillText("SPECULAR · WRAPPED", P, y);
  y += 96;
  g.fillStyle = "#f4f2ef";
  g.font = `800 104px ${serif}`;
  g.fillText(d.label, P, y);
  y += 60;

  const text = (s: string, size: number, color = "#f4f2ef", weight = 600, font = sans) => {
    g.font = `${weight} ${size}px ${font}`;
    g.fillStyle = color;
    g.fillText(fit(g, s, W - 2 * P), P, y);
  };
  const heading = (s: string) => {
    y += 56;
    text(s.toUpperCase(), 22, "#9a978f", 800);
    y += 14;
  };

  if (o.counts && d.counts.length) {
    y += 40;
    const cols = 3;
    const cw = (W - 2 * P) / cols;
    d.counts.slice(0, 6).forEach((k, i) => {
      const cx = P + (i % cols) * cw;
      const cy = y + Math.floor(i / cols) * 130;
      g.fillStyle = "#f4f2ef";
      g.font = `800 72px ${serif}`;
      g.fillText(k.value.toLocaleString(), cx, cy + 60);
      g.fillStyle = "#c4c1bc";
      g.font = `600 24px ${sans}`;
      g.fillText(fit(g, k.label, cw - 20), cx, cy + 96);
    });
    y += Math.ceil(Math.min(6, d.counts.length) / cols) * 130;
  }
  if (o.time && (d.recorded || d.estimated)) {
    heading("Time");
    if (d.recorded) { y += 34; text(`${d.recorded} recorded`, 34, "#f4f2ef", 700); }
    if (d.estimated) { y += 44; text(`${d.estimated} estimated screen time`, 30, "#c4c1bc", 600); }
  }
  if (o.top && d.top.length) {
    heading("Top titles");
    d.top.slice(0, 5).forEach((t, i) => {
      y += 44;
      text(`${i + 1}. ${t.title}${o.ratings && t.rating != null ? `  ·  ${t.rating}★` : ""}`, 32, "#f4f2ef", 650);
    });
  }
  const line = (label: string, items: string[]) => {
    if (!items.length || y > H - 160) return;
    heading(label);
    y += 38;
    text(items.join("  ·  "), 28, "#c4c1bc", 600);
  };
  if (o.genres) line("Genres", d.genres.slice(0, 4));
  if (o.rhythm) line("Rhythm", [d.busiest ? `Biggest month: ${d.busiest}` : "", d.streak > 1 ? `Longest streak: ${d.streak} days` : ""].filter(Boolean));
  if (o.cinema && d.cinema) line("Cinema", [`${d.cinema} visit${d.cinema === 1 ? "" : "s"}`]);
  if (o.spaces) line("Together", d.spaces.slice(0, 3).map((s) => `${s.name} (${s.marks})`));
  if (o.characters) line("Characters", d.characters.slice(0, 4));
  if (o.franchises) line("New franchises", d.franchises.slice(0, 4));

  g.fillStyle = "#85827b";
  g.font = `500 20px ${sans}`;
  g.fillText("From my own records. Estimated time is labelled as estimated.", P, H - 60);
}

function fit(g: CanvasRenderingContext2D, s: string, max: number) {
  if (g.measureText(s).width <= max) return s;
  let t = s;
  while (t.length > 1 && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}
