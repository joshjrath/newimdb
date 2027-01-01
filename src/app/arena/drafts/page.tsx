import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DraftsHome } from "@/components/s5/play/DraftsHome";
import { PlayNav, SpoilerBanner } from "@/components/s5/play/shared";
import { DRAFT_TEMPLATES, listDrafts } from "@/lib/s5/play/drafts";

export const metadata = { title: "Fantasy drafts" };
export const dynamic = "force-dynamic";

export default async function DraftsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/arena/drafts");
  const reveal = (await searchParams).spoilers === "1";
  return (
    <Shell active="arena">
      <header className="page-head">
        <div>
          <h1>Fantasy drafts</h1>
          <p className="sub">Draft dream teams from your characters, titles, franchises and factions. Just for fun — your ratings and rankings stay exactly as they are.</p>
        </div>
      </header>
      <PlayNav at="drafts" />
      <SpoilerBanner reveal={reveal} href="/arena/drafts" />
      <DraftsHome drafts={listDrafts({ reveal })} deleted={listDrafts({ deleted: true, reveal })} templates={DRAFT_TEMPLATES} />
    </Shell>
  );
}
