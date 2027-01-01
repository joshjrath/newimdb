"use client";
import { useState } from "react";

/**
 * Share an approved card (a list, a share link, a Wrapped image) with the system share sheet where
 * supported (Safari on iOS/iPadOS/macOS, Chrome on Android). Otherwise copies the link.
 * Pass only things you chose to share (public share links or generated images) — never private pages.
 */
export function ShareCardButton({ title, text, url, file, label = "Share" }: { title: string; text?: string; url?: string; file?: File; label?: string }) {
  const [done, setDone] = useState<string | null>(null);
  return (
    <button type="button" className="btn small glass" onClick={async () => {
      const data: ShareData = { title, text, url, ...(file ? { files: [file] } : {}) };
      try {
        if (navigator.share && (!file || navigator.canShare?.(data))) {
          await navigator.share(data);
          return;
        }
        if (url) {
          await navigator.clipboard.writeText(url);
          setDone("Link copied");
          setTimeout(() => setDone(null), 2000);
        }
      } catch {
        /* cancelled */
      }
    }}>{done ?? label}</button>
  );
}
