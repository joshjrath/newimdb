import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DnaView } from "@/components/intel/dna/DnaView";
import { dnaDashboard } from "@/lib/intel/dna";

export const metadata = { title: "Entertainment DNA" };
export const dynamic = "force-dynamic";

export default async function DnaPage() {
  await requireOwnerPage("/dna");
  const d = dnaDashboard();
  return (
    <Shell active="dna">
      <header className="page-head">
        <div>
          <h1>Entertainment DNA</h1>
          <p className="sub">What your own ratings and history say about your taste, with the records behind every number.</p>
        </div>
        <Link className="btn small" href="/recommended">Recommendations</Link>
      </header>
      <DnaView d={d} />
    </Shell>
  );
}
