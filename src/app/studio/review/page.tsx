import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { CATEGORY_LABEL, reviewQueue } from "@/lib/s4/memory/review";
import { ReviewCenter } from "@/components/s4/memory/ReviewCenter";

export const metadata = { title: "Metadata Review" };
export const dynamic = "force-dynamic";

export default async function ReviewPage() {
  await requireOwnerPage("/studio/review");
  return (
    <Shell active="health">
      <header className="page-head">
        <div>
          <h1>Metadata Review</h1>
          <p className="sub">Gaps and inconsistencies in your library's metadata, with where each came from and what it would touch. Changes happen only when you approve one.</p>
        </div>
      </header>
      <ReviewCenter initial={reviewQueue({ limit: 50 })} labels={CATEGORY_LABEL} />
    </Shell>
  );
}
