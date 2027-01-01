import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { CompareAdd, CompareRemove, SaveComparison, SavedList } from "@/components/s4/depth/CompareTools";
import { SubjectChip } from "@/components/s4/depth/ui";
import { compare, parseSubjects, savedComparisons } from "@/lib/s4/depth/compare";

export const metadata = { title: "Compare" };
export const dynamic = "force-dynamic";

const fmt = (v: number | null | undefined) => (v == null ? "—" : `${v}★`);
const mins = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);

export default async function ComparePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/compare");
  const sp = await searchParams;
  const refs = parseSubjects(sp.s ?? "");
  const current = refs.map((r) => `${r.subject}:${r.id}`).join(",");
  const saved = savedComparisons();
  const c = refs.length >= 2 ? compare(refs) : null;
  return (
    <Shell active="rankings">
      <header className="page-head">
        <div>
          <h1>Compare</h1>
          <p className="sub">Two or more side by side. Your opinion, your records and the metadata are kept apart.</p>
        </div>
        {c && <SaveComparison subjects={current} />}
      </header>
      <DepthNav at="compare" />
      {!c && (
        <div className="panel empty-panel">
          <h2>{refs.length === 1 ? "Add one more to compare" : "Pick what to compare"}</h2>
          <p className="muted">Titles of any kind (e.g. a manga and its anime) or characters. Start from a title or character page, or search below.</p>
        </div>
      )}
      {c && (
        <div className="dp-compare-wrap" role="region" aria-label="Comparison" tabIndex={0}>
          <table className="dp-compare">
            <caption className="visually-hidden">Side-by-side comparison</caption>
            <thead>
              <tr>
                <th scope="col"><span className="visually-hidden">Field</span></th>
                {c.columns.map((col, i) => (
                  <th key={i} scope="col">
                    <SubjectChip card={col.card}><CompareRemove current={current} k={col.slot != null && refs[col.slot] ? `${refs[col.slot].subject}:${refs[col.slot].id}` : ""} label={col.card.title} /></SubjectChip>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="dp-compare-group"><th scope="rowgroup" colSpan={c.columns.length + 1}>Your opinion</th></tr>
              <tr><th scope="row">Overall rating</th>{c.columns.map((col, i) => <td key={i} className="dp-big">{fmt(col.opinion.overall)}</td>)}</tr>
              <tr><th scope="row">Criteria average</th>{c.columns.map((col, i) => <td key={i}>{col.opinion.criteriaAverage ?? "—"}</td>)}</tr>
              {c.criteria.map((k) => <tr key={k.key}><th scope="row">{k.label}</th>{c.columns.map((col, i) => <td key={i}>{fmt(col.opinion.criteria[k.key])}</td>)}</tr>)}
              <tr><th scope="row">Arena</th>{c.columns.map((col, i) => <td key={i}>{col.opinion.arena ? <>#{col.opinion.arena.rank} of {col.opinion.arena.of}<br /><span className="muted dp-small">{col.opinion.arena.wins}–{col.opinion.arena.losses}{col.opinion.arena.ties ? `–${col.opinion.arena.ties}` : ""}</span></> : "—"}</td>)}</tr>
              <tr><th scope="row">Favourite</th>{c.columns.map((col, i) => <td key={i}>{col.opinion.favorite ? "♥" : "—"}</td>)}</tr>
              <tr><th scope="row">Your words</th>{c.columns.map((col, i) => <td key={i} className="dp-review">{col.opinion.review ? (col.opinion.review.spoiler ? <details><summary>Contains spoilers</summary>{col.opinion.review.excerpt}</details> : col.opinion.review.excerpt) : "—"}</td>)}</tr>
              {c.columns.some((col) => col.records) && (
                <>
                  <tr className="dp-compare-group"><th scope="rowgroup" colSpan={c.columns.length + 1}>Your records</th></tr>
                  <tr><th scope="row">Status</th>{c.columns.map((col, i) => <td key={i}>{col.records?.status ?? "—"}</td>)}</tr>
                  <tr><th scope="row">Progress</th>{c.columns.map((col, i) => <td key={i}>{col.records?.completion ? `${col.records.completion.done} / ${col.records.completion.total}` : "—"}</td>)}</tr>
                  <tr><th scope="row">Recorded time</th>{c.columns.map((col, i) => <td key={i}>{col.records ? mins(col.records.recordedMin) : "—"}</td>)}</tr>
                  <tr><th scope="row">Estimated time</th>{c.columns.map((col, i) => <td key={i}>{col.records ? <>{mins(col.records.estimatedMin)} <span className="muted dp-small">(estimate)</span></> : "—"}</td>)}</tr>
                  <tr><th scope="row">Rewatches</th>{c.columns.map((col, i) => <td key={i}>{col.records ? col.records.rewatches : "—"}</td>)}</tr>
                  <tr><th scope="row">Shared / solo</th>{c.columns.map((col, i) => <td key={i}>{col.records ? `${col.records.shared} shared · ${col.records.solo} solo` : "—"}</td>)}</tr>
                  <tr><th scope="row">Characters</th>{c.columns.map((col, i) => <td key={i}>{col.records ? col.records.characters : "—"}</td>)}</tr>
                </>
              )}
              <tr className="dp-compare-group"><th scope="rowgroup" colSpan={c.columns.length + 1}>Metadata</th></tr>
              <tr><th scope="row">Details</th>{c.columns.map((col, i) => <td key={i}><ul className="dp-meta">{col.metadata.map((m, j) => <li key={j}><span className="muted">{m.label}:</span> {m.value}</li>)}</ul></td>)}</tr>
            </tbody>
          </table>
        </div>
      )}
      {c && c.missing > 0 && <p className="notice">{c.missing} item{c.missing === 1 ? " no longer exists" : "s no longer exist"} and {c.missing === 1 ? "was" : "were"} left out.</p>}
      <CompareAdd current={current} />
      <SavedList saved={saved} />
      <p className="dp-small muted"><Link href="/lab?tab=adaptations">Adaptation pairs in Rating Lab →</Link></p>
    </Shell>
  );
}
