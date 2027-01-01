import Link from "next/link";
import { Poster } from "@/components/Poster";
import { TYPE_LABEL } from "@/lib/domain/types";
import type { Rec } from "@/lib/intel/contracts";

/**
 * An artwork shelf of the strongest picks (visual only: same results, same order, same reasons as
 * the list below). Sample/fixture items are never shown here.
 */
export function PickShelf({ items, title = "Spotlight" }: { items: Rec[]; title?: string }) {
  const shown = items.filter((r) => r.origin !== "sample" && r.posterUrl).slice(0, 8);
  if (shown.length < 3) return null;
  return (
    <section className="pick-shelf" aria-labelledby="pick-shelf-h">
      <h2 id="pick-shelf-h" className="display">{title}</h2>
      <ol className="pick-shelf-row">
        {shown.map((r, i) => {
          const inner = (
            <>
              <Poster url={r.posterUrl ?? null} title={r.title} priority={i < 3} />
              <span className="pick-shelf-text">
                <b>{r.title}</b>
                <small>{TYPE_LABEL[r.type]}{r.year ? ` · ${r.year}` : ""}{r.origin === "cached" ? " · cached" : r.origin === "live" ? " · catalogue" : ""}</small>
                {r.reasons[0] && <small className="pick-shelf-why">{r.reasons[0].text}</small>}
              </span>
            </>
          );
          return <li key={r.key} className={i === 0 ? "lead" : ""}>{r.href ? <Link href={r.href} className="pick-shelf-card">{inner}</Link> : <span className="pick-shelf-card">{inner}</span>}</li>;
        })}
      </ol>
    </section>
  );
}
