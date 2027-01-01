import Link from "next/link";
import type { HqCard } from "@/lib/s4/anime/hq";
import { posterSrc } from "@/lib/posterSrc";
import { NextUp, type NextUpTarget } from "@/components/s5/ux/NextUp";

/** A horizontal shelf of artwork cards (server component; scrolls sideways on phones, wraps on wide screens). */
export function Shelf({ id, title, items, empty, more, next }: { id: string; title: string; items: HqCard[]; empty: string; more?: { href: string; label: string }; next?: Record<number, NextUpTarget> }) {
  return (
    <section className="an-shelf" aria-labelledby={id}>
      <div className="an-shelf-head">
        <h2 id={id} className="panel-title">{title}</h2>
        {more && <Link className="an-more" href={more.href}>{more.label} →</Link>}
      </div>
      {items.length ? (
        <ul className="an-row" role="list">
          {items.map((c) => (
            <li key={c.id}>
              <Link href={c.href} className="an-card">
                <span className="an-art">
                  {posterSrc(c.posterUrl) ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={posterSrc(c.posterUrl)!} alt="" loading="lazy" decoding="async" />
                  ) : (
                    <span className="an-art-fallback" aria-hidden="true">{c.title.slice(0, 2)}</span>
                  )}
                  {c.badge && <span className="an-badge">{c.badge}</span>}
                </span>
                <span className="an-card-title">{c.title}</span>
                <span className="an-card-line">{c.line}</span>
                {c.percent != null && (
                  <span className="an-meter" role="img" aria-label={`${Math.round(c.percent)}% watched`}>
                    <span style={{ width: `${Math.max(2, Math.min(100, c.percent))}%` }} />
                  </span>
                )}
              </Link>
              {next?.[c.id] && <NextUp target={next[c.id]} title={c.title} compact />}
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint an-empty">{empty}</p>
      )}
    </section>
  );
}
