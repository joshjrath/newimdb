"use client";
import Link from "next/link";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { useToast } from "@/components/Toasts";
import type { JournalPrompt as Prompt } from "@/lib/s5/journal/prompts";

/**
 * One gentle prompt, from something that really happened. "Not now" hides it for this visit;
 * "Don't suggest this again" dismisses it permanently. Never a notification, never required.
 */
export function JournalPrompt({ prompt, compact = false }: { prompt: Prompt; compact?: boolean }) {
  const toast = useToast();
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const qs = new URLSearchParams({ prompt: prompt.key, ...(prompt.mediaId ? { media: String(prompt.mediaId) } : {}), ...(prompt.franchiseId ? { franchise: String(prompt.franchiseId) } : {}) });
  return (
    <aside className={`jr-prompt${compact ? " compact" : ""}`} aria-label="A journal prompt">
      <span className="jr-prompt-kicker">A thought to write down, if you like</span>
      <p className="jr-prompt-text">{prompt.text}</p>
      <small className="hint">{prompt.because}</small>
      <div className="mv-actions">
        <Link className="btn small primary" href={`/journal/new?${qs}`}>Write about it</Link>
        <button className="btn small ghost" onClick={() => setHidden(true)}>Not now</button>
        <button className="btn small ghost" onClick={async () => {
          try { await eco("journal.dismissPrompt", { key: prompt.key }); setHidden(true); }
          catch (e) { toast.push("error", (e as Error).message); }
        }}>Don't suggest this again</button>
      </div>
    </aside>
  );
}
