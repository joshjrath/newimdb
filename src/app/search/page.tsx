import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { KIND_LABEL, search, SEARCH_KINDS, type SearchKind } from "@/lib/s4/search";
import { SearchView } from "@/components/s4/memory/SearchView";

export const metadata = { title: "Search" };
export const dynamic = "force-dynamic";

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string; kinds?: string }> }) {
  await requireOwnerPage("/search");
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 200);
  const kinds = (sp.kinds ?? "").split(",").filter((k): k is SearchKind => (SEARCH_KINDS as readonly string[]).includes(k));
  const initial = q.trim().length >= 2 ? search(q, { kinds, limit: 60 }) : null;
  return (
    <Shell active="assistant">
      <header className="page-head">
        <div>
          <h1>Search</h1>
          <p className="sub">Everything you've logged, rated, noted and remembered. Anything after where you are stays hidden.</p>
        </div>
      </header>
      <SearchView initialQ={q} initialKinds={kinds} initial={initial} labels={KIND_LABEL} />
    </Shell>
  );
}
