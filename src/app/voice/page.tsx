import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listVoiceNotes } from "@/lib/voice/notes";
import { VoiceOpen } from "@/components/voice/VoiceOpen";

export const metadata = { title: "Voice notes" };
export const dynamic = "force-dynamic";

/** Your voice notes: searchable transcripts, newest first. */
export default async function VoicePage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  await requireOwnerPage("/voice");
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 200);
  const page = Math.max(0, Number(sp.page) || 0);
  const { items, total } = listVoiceNotes({ q, limit: 30, offset: page * 30 });
  return (
    <Shell active="voice">
      <header className="page-head">
        <div>
          <h1>Voice notes</h1>
          <p className="sub">Say what you watched, read or played, what you thought, or how your day in entertainment went. Nothing changes in your library until you approve it.</p>
        </div>
        <VoiceOpen />
      </header>
      <form className="vc-search" action="/voice">
        <input name="q" defaultValue={q} placeholder="Search what you said: a title, a theory, why you dropped something…" aria-label="Search voice notes" />
        <button className="btn">Search</button>
      </form>
      {items.length === 0 ? (
        <p className="vc-muted vc-empty">{q ? `Nothing you said matches “${q}”.` : "No voice notes yet. Press Voice at the top of any page to record one."}</p>
      ) : (
        <ul className="vc-list">
          {items.map((n) => (
            <li key={n.id}>
              <Link href={`/voice/${n.id}`} className="vc-row">
                <span className={`vc-row-mode m-${n.mode}`}>{n.mode === "recap" ? "Recap" : n.mode === "review" ? "Review" : "Note"}</span>
                <span className="vc-row-main">
                  <b>{n.titles.map((t) => t.title).join(", ") || "General"}</b>
                  <span>{n.summary || n.excerpt}</span>
                </span>
                <span className="vc-row-side">
                  <time dateTime={n.recordedAt}>{new Date(n.recordedAt).toLocaleDateString()}</time>
                  {n.pending > 0 && <small className="vc-pending">{n.pending} to review</small>}
                  {n.hasAudio && <small>audio</small>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {total > (page + 1) * 30 && <p><Link className="btn small" href={`/voice?${new URLSearchParams({ q, page: String(page + 1) })}`}>Older</Link></p>}
    </Shell>
  );
}
