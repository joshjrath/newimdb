import Link from "next/link";
import { mediaHref } from "@/lib/domain/links";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { formatDate } from "@/lib/format";
import type { backlogInsights } from "@/lib/repo/eco/queue";

const KIND_WORDS: Record<string, [string, string]> = { movie: ["film", "films"], tv: ["show", "shows"], anime: ["anime", "anime"], game: ["game", "games"], book: ["book", "books"], manga: ["manga", "manga"], comic: ["comic", "comics"] };
const kindCount = (t: string, n: number) => (KIND_WORDS[t] ?? [TYPE_LABEL[t as MediaType] ?? t, TYPE_LABEL[t as MediaType] ?? t])[n === 1 ? 0 : 1];
type Data = ReturnType<typeof backlogInsights>;
const link = (m: { id: number; type: string; title: string }) => <Link href={mediaHref({ id: m.id, type: m.type as MediaType, title: m.title })}>{m.title}</Link>;

/** Backlog intelligence: suggestions only. Nothing changes status by itself. */
export function BacklogPanel({ data }: { data: Data }) {
  const empty = !data.nearlyDone.length && !data.stalled.length && !data.longPlanned.length;
  return (
    <section className="panel q-panel" aria-labelledby="backlog-h">
      <h2 id="backlog-h">Backlog</h2>
      {data.plannedByKind.length > 0 && (
        <p className="hint">
          Planned: {data.plannedByKind.map((k) => `${k.n} ${kindCount(k.type, k.n)}`).join(" · ")}
        </p>
      )}
      {empty && <p className="hint">Nothing stalled, nearly finished or waiting a long time. Nice.</p>}
      {data.nearlyDone.length > 0 && (
        <>
          <h3 className="label">Nearly done</h3>
          <ul className="plain-list">{data.nearlyDone.map((m) => <li key={`n${m.id}`}>{link(m)} · {m.pct}%</li>)}</ul>
        </>
      )}
      {data.stalled.length > 0 && (
        <>
          <h3 className="label">Stalled (no activity for 2 months)</h3>
          <ul className="plain-list">{data.stalled.map((m) => <li key={`s${m.id}`}>{link(m)} · last {formatDate(m.last.slice(0, 10))}</li>)}</ul>
        </>
      )}
      {data.longPlanned.length > 0 && (
        <>
          <h3 className="label">Waiting over a year</h3>
          <ul className="plain-list">{data.longPlanned.map((m) => <li key={`p${m.id}`}>{link(m)} · added {formatDate(m.since.slice(0, 10))}</li>)}</ul>
        </>
      )}
    </section>
  );
}
