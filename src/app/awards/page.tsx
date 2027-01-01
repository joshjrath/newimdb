import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { NewCeremony } from "@/components/s4/depth/Awards";
import { listCeremonies } from "@/lib/s4/depth/awards";

export const metadata = { title: "Specular Awards" };
export const dynamic = "force-dynamic";

export default async function AwardsPage() {
  await requireOwnerPage("/awards");
  const list = listCeremonies();
  const today = new Date();
  const year = today.getUTCFullYear();
  // Early in the year (January–February) the year that just ended is the natural one to look back
  // on, unless it already has a ceremony; otherwise the current year. Always editable.
  const suggested = today.getUTCMonth() <= 1 && !list.some((c) => c.year === year - 1) ? year - 1 : year;
  const drafts = list.filter((c) => c.status === "draft");
  const archive = list.filter((c) => c.status === "final");
  const Row = ({ c }: { c: (typeof list)[number] }) => (
    <li className="dp-aw-row">
      <Link href={`/awards/${c.id}`}><strong>{c.name}</strong></Link>
      <span className="muted dp-small">{c.fromDay} → {c.toDay} · {c.categories} categories · {c.winners} winner{c.winners === 1 ? "" : "s"} chosen</span>
      {c.status === "final" ? <span className="pill">Archived</span> : <span className="pill">Draft</span>}
    </li>
  );
  return (
    <Shell active="rankings">
      <header className="page-head dp-aw-hero">
        <div>
          <h1>Specular Awards</h1>
          <p className="sub">Your own ceremonies for a year or any period. Nominees come from what you actually watched, played and read; winners are chosen only by you.</p>
        </div>
      </header>
      <DepthNav at="awards" />
      {drafts.length > 0 && (
        <section className="panel dp-section" aria-labelledby="dr-h"><h2 id="dr-h">In progress</h2><ul className="dp-list">{drafts.map((c) => <Row key={c.id} c={c} />)}</ul></section>
      )}
      <NewCeremony suggestedYear={suggested} currentYear={year} />
      <section className="panel dp-section" aria-labelledby="ar-h">
        <h2 id="ar-h">Archive</h2>
        {archive.length === 0 ? <p className="muted">Finalized ceremonies are kept here permanently.</p> : <ul className="dp-list">{archive.map((c) => <Row key={c.id} c={c} />)}</ul>}
      </section>
    </Shell>
  );
}
