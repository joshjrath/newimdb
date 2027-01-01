import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listFranchises } from "@/lib/repo/eco/franchises";
import { FranchisesIndex } from "@/components/eco/social/FranchisesIndex";

export const metadata = { title: "Franchises" };

export default async function FranchisesPage() {
  await requireOwnerPage("/franchises");
  return (
    <Shell active="lists">
      <header className="page-head">
        <div>
          <h1>Franchises &amp; universes</h1>
          <p className="sub">Films, shows, games, books and comics that belong together, in your own order. Adaptations stay separate titles, never merged.</p>
        </div>
      </header>
      <FranchisesIndex initial={listFranchises()} />
    </Shell>
  );
}
