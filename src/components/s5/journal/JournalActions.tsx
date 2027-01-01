"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { eco } from "@/lib/client/eco";
import { ApiError } from "@/lib/client/api";
import { useToast } from "@/components/Toasts";
import type { JournalEntryView } from "@/lib/s5/journal/entries";
import type { JBlock } from "@/lib/s5/journal/markup";
import { JournalBody } from "./JournalBody";

/** Favourite, edit, history, delete (recoverable) and the Ash HQ excerpt controls for one entry. */
export function JournalEntryActions({ entry }: { entry: JournalEntryView }) {
  const router = useRouter();
  const toast = useToast();
  const [fav, setFav] = useState(entry.favourite);
  const [revs, setRevs] = useState<{ id: number; title: string; chars: number; savedAt: string }[] | null>(null);
  const [view, setView] = useState<{ id: number; title: string; blocks: JBlock[]; savedAt: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const toggleFav = async () => {
    try {
      const r = await eco<JournalEntryView>("journal.favourite", { id: entry.id, favourite: !fav });
      setFav(r.favourite);
      router.refresh();
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  const del = async () => {
    try {
      const r = await eco<{ undoToken: string | null }>("journal.delete", { id: entry.id });
      toast.push("ok", "Entry moved to Recently Deleted", r.undoToken ? { label: "Undo", run: () => eco("undo", { token: r.undoToken }).then(() => router.push(`/journal/${entry.id}`), (e) => toast.push("error", (e as Error).message)) } : undefined);
      router.push("/journal");
      router.refresh();
    } catch (e) { toast.push("error", (e as Error).message); }
  };

  return (
    <div className="jr-actions">
      <div className="mv-actions">
        <Link className="btn small" href={`/journal/${entry.id}?edit=1`}>Edit</Link>
        <button className="btn small" aria-pressed={fav} onClick={toggleFav}>{fav ? "★ Favourite" : "☆ Favourite"}</button>
        <button className="btn small ghost" onClick={async () => setRevs(revs ? null : await eco("journal.revisions", { id: entry.id }))}>History ({entry.revisions})</button>
        {confirmDelete ? (
          <span className="mv-confirm"><span>Move this entry to Recently Deleted? You can restore it for 14 days.</span><button className="btn small danger" onClick={del}>Delete</button><button className="btn small ghost" onClick={() => setConfirmDelete(false)}>Keep</button></span>
        ) : (
          <button className="btn small ghost" onClick={() => setConfirmDelete(true)}>Delete…</button>
        )}
      </div>
      {revs && (
        <section className="panel jr-history" aria-label="Earlier versions">
          {revs.length === 0 ? <p className="hint">No earlier versions yet. Each time you change the words, the previous version is kept here.</p> : (
            <ul>{revs.map((r) => (
              <li key={r.id}>
                <span>{new Date(r.savedAt).toLocaleString()}</span> <small className="hint">{r.title || "Untitled"} · {r.chars} characters</small>
                <button className="btn small ghost" onClick={async () => setView(await eco("journal.revision", { id: r.id }))}>View</button>
                <button className="btn small" onClick={async () => {
                  try { await eco("journal.restoreRevision", { id: r.id, expectUpdatedAt: entry.updatedAt }); toast.push("ok", "Earlier version restored (the current one was kept in history)"); setRevs(null); setView(null); router.refresh(); }
                  catch (e) { toast.push("error", (e as Error).message); }
                }}>Restore</button>
              </li>
            ))}</ul>
          )}
          {view && <div className="jr-rev-view"><span className="mv-label">Version from {new Date(view.savedAt).toLocaleString()}</span><JournalBody blocks={view.blocks} /></div>}
        </section>
      )}
    </div>
  );
}

/**
 * Share one excerpt with Ash HQ. Private by default; you choose the words, see exactly what would
 * be shared, confirm, and can withdraw at any time (connected apps are told to delete it).
 */
export function JournalShare({ entry, suggestion }: { entry: JournalEntryView; suggestion: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(suggestion);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const ask = async () => {
    setBusy(true);
    try {
      await eco("journal.share", { id: entry.id, excerpt: text });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && typeof e.body.excerpt === "string") setConfirming(e.body.excerpt);
      else toast.push("error", (e as Error).message);
    } finally { setBusy(false); }
  };
  const confirm = async () => {
    setBusy(true);
    try {
      await eco("journal.share", { id: entry.id, excerpt: confirming, confirm: true });
      toast.push("ok", "Excerpt approved for Ash HQ");
      setConfirming(null); setOpen(false);
      router.refresh();
    } catch (e) { toast.push("error", (e as Error).message); } finally { setBusy(false); }
  };
  const withdraw = async () => {
    setBusy(true);
    try {
      await eco("journal.unshare", { id: entry.id });
      toast.push("ok", "Approval withdrawn — connected apps are told to delete it");
      router.refresh();
    } catch (e) { toast.push("error", (e as Error).message); } finally { setBusy(false); }
  };

  if (entry.shareExcerpt) {
    return (
      <section className="panel jr-share is-shared" aria-label="Shared with Ash HQ">
        <span className="mv-label">Approved for Ash HQ · {entry.shareApprovedAt?.slice(0, 10)}</span>
        <blockquote className="jr-share-text">{entry.shareExcerpt}</blockquote>
        <p className="hint">Only these words are shared — never the rest of the entry, its images, links or your other entries.</p>
        <button className="btn small" onClick={withdraw} disabled={busy}>Withdraw approval</button>
      </section>
    );
  }
  if (!open) return <button className="btn small ghost jr-share-open" onClick={() => setOpen(true)}>Share an excerpt with Ash HQ…</button>;
  return (
    <section className="panel jr-share" aria-label="Share an excerpt">
      <span className="mv-label">Share an excerpt with Ash HQ</span>
      <p className="hint">Private by default. Choose up to 500 characters from this entry. Nothing else is shared.</p>
      {confirming == null ? (
        <>
          <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={600} aria-label="Excerpt" />
          <div className="mv-actions"><button className="btn small" onClick={ask} disabled={busy || !text.trim()}>Review what will be shared</button><button className="btn small ghost" onClick={() => setOpen(false)}>Cancel</button></div>
        </>
      ) : (
        <div className="mv-confirm">
          <p>Exactly this text will be shared with Ash HQ once it's connected:</p>
          <blockquote className="jr-share-text">{confirming}</blockquote>
          <button className="btn small primary" onClick={confirm} disabled={busy}>Approve and share</button>
          <button className="btn small ghost" onClick={() => setConfirming(null)}>Back</button>
        </div>
      )}
    </section>
  );
}

/** Remove one attached image (recoverable). */
export function JournalDetach({ id }: { id: number }) {
  const router = useRouter();
  const toast = useToast();
  return (
    <button className="btn small ghost" onClick={async () => {
      try {
        const r = await eco<{ undoToken: string | null }>("journal.detach", { id });
        toast.push("ok", "Image removed", r.undoToken ? { label: "Undo", run: () => eco("undo", { token: r.undoToken }).then(() => router.refresh()) } : undefined);
        router.refresh();
      } catch (e) { toast.push("error", (e as Error).message); }
    }}>Remove</button>
  );
}

/** Download every entry as Markdown or JSON (generated on the server from your records). */
export function JournalExport() {
  const toast = useToast();
  const dl = async (format: "json" | "markdown") => {
    try {
      const r = await eco<{ markdown?: string }>("journal.export", { format });
      const text = format === "json" ? JSON.stringify(r, null, 2) : r.markdown ?? "";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: format === "json" ? "application/json" : "text/markdown" }));
      a.download = `journal-${new Date().toISOString().slice(0, 10)}.${format === "json" ? "json" : "md"}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (e) { toast.push("error", (e as Error).message); }
  };
  return (
    <details className="jr-export">
      <summary className="btn small ghost">Export</summary>
      <div className="jr-export-menu">
        <button className="btn small" onClick={() => dl("markdown")}>Markdown</button>
        <button className="btn small" onClick={() => dl("json")}>JSON</button>
      </div>
    </details>
  );
}
