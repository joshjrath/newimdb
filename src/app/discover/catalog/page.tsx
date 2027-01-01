import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { CatalogBrowser } from "@/components/eco/hub/CatalogBrowser";
import { CATALOG_KINDS } from "@/components/eco/hub/logic";
import { catalogStatus, fixturesOn, type CatalogKind } from "@/lib/providers/catalog";

export const metadata = { title: "Catalogue" };

export default async function CatalogPage({ searchParams }: { searchParams: Promise<{ kind?: string; q?: string }> }) {
  await requireOwnerPage("/discover/catalog");
  const { kind, q } = await searchParams;
  const k = (CATALOG_KINDS as readonly string[]).includes(kind ?? "") ? (kind as CatalogKind) : "game";
  const status = catalogStatus();
  return (
    <Shell active="recommended">
      <div className="page-head">
        <h1>Catalogue</h1>
        <p className="hint">Find games, books, manga and comics from public catalogues and add them to your plans.</p>
      </div>
      {fixturesOn() && <div className="notice warn">Sample mode is on (CATALOG_FIXTURES=1). Results marked “Sample data (not live)” are made up for testing.</div>}
      <CatalogBrowser kind={k} initialQuery={(q ?? "").slice(0, 120)} providers={status} fixturesAddable={fixturesOn()} mode="discover" />
    </Shell>
  );
}
