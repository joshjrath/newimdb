import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { collectionTotals, listCollection } from "@/lib/s4/track/collection";
import { CollectionRoom } from "@/components/s4/track/CollectionRoom";
import { MEDIA_TYPES, type MediaType } from "@/lib/domain/types";

export const metadata = { title: "Collection Room" };
type SP = Record<string, string | undefined>;
const VIEWS = ["shelves", "wall", "grid", "list"] as const;
const SCOPES = ["owned", "wishlist", "access", "all"] as const;

export default async function CollectionPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireOwnerPage("/collection");
  const sp = await searchParams;
  const view = (VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as (typeof VIEWS)[number]) : "shelves";
  const scope = (SCOPES as readonly string[]).includes(sp.scope ?? "") ? (sp.scope as (typeof SCOPES)[number]) : "owned";
  const type = (MEDIA_TYPES as readonly string[]).includes(sp.type ?? "") ? (sp.type as MediaType) : undefined;
  const page = Math.max(1, Number(sp.page) || 1);
  const r = listCollection({ scope, type, shelf: sp.shelf?.slice(0, 60), platform: sp.platform?.slice(0, 60), q: sp.q?.slice(0, 100), page, pageSize: view === "list" ? 100 : 60 });
  return (
    <Shell active="lists">
      <header className="page-head">
        <div>
          <p className="eyebrow">Collections</p>
          <h1>Collection Room</h1>
          <p className="sub">What you own and where it lives: Blu-rays, games, book editions, manga volumes, comic issues and digital copies, plus your wishlist. One review per title, however many copies.</p>
        </div>
      </header>
      <CollectionRoom items={r.items} totals={collectionTotals()} total={r.total} page={r.page} pageSize={r.pageSize} view={view} scope={scope} />
    </Shell>
  );
}
