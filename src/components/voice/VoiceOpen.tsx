"use client";
/** Opens the recorder from a page (the same one as the top bar's Voice button). */
export function VoiceOpen({ label = "Record a voice note" }: { label?: string }) {
  return <button className="btn primary" onClick={() => window.dispatchEvent(new Event("voice:open"))}>{label}</button>;
}
