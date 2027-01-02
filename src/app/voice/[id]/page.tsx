import { notFound } from "next/navigation";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getVoiceNote } from "@/lib/voice/notes";
import { VoiceReview } from "@/components/voice/VoiceReview";

export const metadata = { title: "Review voice note" };
export const dynamic = "force-dynamic";

export default async function VoiceNotePage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  await requireOwnerPage(`/voice/${id}`);
  const note = Number.isInteger(id) ? getVoiceNote(id) : null;
  if (!note) notFound();
  return (
    <Shell active="voice">
      <header className="page-head">
        <div>
          <h1>Review voice note</h1>
          <p className="sub">What you stated is kept apart from what was inferred. Approve, edit or dismiss each one.</p>
        </div>
      </header>
      <VoiceReview initial={note} />
    </Shell>
  );
}
