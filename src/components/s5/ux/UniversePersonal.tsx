import Link from "next/link";
import type { FranchisePersonal, FranchiseInsight } from "@/lib/s5/ux/universe";
import { TYPE_LABEL } from "@/lib/domain/types";

const fmtDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * "You and this universe": your activity, favourites, memories, journal, adaptations, awards and
 * Arena entries for one franchise (server component; data already spoiler-filtered).
 */
export function UniversePersonal({ p, completion, insights, franchiseId }: { p: FranchisePersonal; completion: { type: string; done: number; total: number }[]; insights: FranchiseInsight[]; franchiseId: number }) {
  const totalDone = completion.reduce((a, c) => a + c.done, 0);
  const total = completion.reduce((a, c) => a + c.total, 0);
  const pct = total ? Math.round((totalDone / total) * 100) : 0;
  const nothing = !p.timeline.length && !p.favouriteCharacters.length && !p.memories.length && !p.journal.length && !p.adaptations.length && !p.awards.length && !p.arena.length;
  return (
    <section className="ux-uv-you" aria-labelledby="uv-you">
      <header className="ux-uv-you-head">
        <div>
          <p className="eyebrow">Your story here</p>
          <h2 id="uv-you">You and this universe</h2>
          {p.span.first ? (
            <p className="sub">From {fmtDay(p.span.first)} to {fmtDay(p.span.last!)}, on {p.span.activeDays} day{p.span.activeDays === 1 ? "" : "s"} you recorded.</p>
          ) : (
            <p className="sub">Nothing dated yet. What you watch, read and play in these titles builds your timeline here.</p>
          )}
        </div>
        {total > 0 && (
          <div className="ux-uv-ring" role="img" aria-label={`${totalDone} of ${total} titles finished`} style={{ ["--pct" as string]: `${pct}%` }}>
            <b>{pct}%</b>
            <small>{totalDone} of {total} finished</small>
          </div>
        )}
      </header>
      {completion.length > 1 && (
        <ul className="ux-uv-completion" aria-label="Finished, by kind">
          {completion.map((c) => (
            <li key={c.type}><span>{TYPE_LABEL[c.type as keyof typeof TYPE_LABEL] ?? c.type}</span><span className="meter" aria-hidden="true"><span style={{ width: `${c.total ? Math.round((c.done / c.total) * 100) : 0}%` }} /></span><span className="ux-dim">{c.done}/{c.total}</span></li>
          ))}
        </ul>
      )}
      {insights.length > 0 && (
        <dl className="ux-uv-insights">
          {insights.map((i) => <div key={i.label}><dt>{i.label}</dt><dd>{i.href ? <Link href={i.href}>{i.value}</Link> : i.value}</dd></div>)}
        </dl>
      )}
      {nothing ? null : (
        <div className="ux-uv-grid">
          {p.timeline.length > 0 && (
            <div className="ux-uv-card ux-uv-timeline">
              <h3>Recent activity</h3>
              <ol>
                {p.timeline.map((t, i) => (
                  <li key={`${t.day}${t.href}${i}`}><time dateTime={t.day}>{fmtDay(t.day)}</time><span><Link href={t.href}>{t.title}</Link><small>{t.what}</small></span></li>
                ))}
              </ol>
              <Link className="row-link" href="/history">Time Machine →</Link>
            </div>
          )}
          {(p.favouriteCharacters.length > 0 || p.hiddenFavourites > 0) && (
            <div className="ux-uv-card">
              <h3>Favourite characters</h3>
              <ul className="an-chips" role="list">
                {p.favouriteCharacters.map((c) => <li key={c.id}><Link className="chip" href={`/characters/${c.id}`}>{c.favorite ? "♥ " : ""}{c.name}{c.rating != null ? ` · ${c.rating}★` : ""}</Link></li>)}
              </ul>
              {p.hiddenFavourites > 0 && <p className="hint">{p.hiddenFavourites} more hidden until they appear where you are.</p>}
            </div>
          )}
          {(p.memories.length > 0 || p.journal.length > 0) && (
            <div className="ux-uv-card">
              <h3>Memories &amp; journal</h3>
              <ul className="an-list" role="list">
                {p.journal.map((j) => <li key={`j${j.id}`}><Link href={j.href}>{j.title}</Link><span className="an-dim">Journal{j.day ? ` · ${j.day}` : ""}</span></li>)}
                {p.memories.map((m) => <li key={`m${m.id}`}><Link href={m.href}>{m.title}</Link><span className="an-dim">Memory{m.day ? ` · ${m.day.slice(0, 10)}` : ""}</span></li>)}
              </ul>
            </div>
          )}
          {p.adaptations.length > 0 && (
            <div className="ux-uv-card">
              <h3>Adaptations compared</h3>
              <ul className="ux-uv-adapt" role="list">
                {p.adaptations.map((x) => (
                  <li key={`${x.a.id}-${x.b.id}`}>
                    <Link href={x.a.href}>{x.a.title}</Link><span className="an-dim">{TYPE_LABEL[x.a.type]}{x.a.rating != null ? ` · ${x.a.rating}★` : " · not rated"}</span>
                    <span className="ux-uv-vs" aria-hidden="true">↔</span>
                    <Link href={x.b.href}>{x.b.title}</Link><span className="an-dim">{TYPE_LABEL[x.b.type]}{x.b.rating != null ? ` · ${x.b.rating}★` : " · not rated"}</span>
                  </li>
                ))}
              </ul>
              <Link className="row-link" href="/compare">Compare in detail →</Link>
            </div>
          )}
          {p.awards.length > 0 && (
            <div className="ux-uv-card">
              <h3>Your awards</h3>
              <ul className="an-list" role="list">
                {p.awards.map((a, i) => <li key={i}><Link href={a.href}>{a.category}</Link><span className="an-dim">{a.subject} · {a.status === "winner" ? "🏆 Winner" : a.status} · {a.ceremony}</span></li>)}
              </ul>
            </div>
          )}
          {p.arena.length > 0 && (
            <div className="ux-uv-card">
              <h3>Drafts &amp; tournaments</h3>
              <ul className="an-list" role="list">
                {p.arena.map((a) => <li key={`${a.kind}${a.id}`}><Link href={a.href}>{a.name}</Link><span className="an-dim">{a.kind === "draft" ? "Draft" : "Tournament"} · {a.status}</span></li>)}
              </ul>
            </div>
          )}
        </div>
      )}
      {nothing && (
        <div className="ux-uv-empty">
          <p>Rate titles, favourite characters, capture moments or write in your journal about this universe and it all gathers here.</p>
          <div className="toolbar">
            <Link className="btn small" href={`/journal?new=1&franchise=${franchiseId}`}>Write about it</Link>
            <Link className="btn small ghost" href="/arena/tournaments?new=1">Start a tournament</Link>
          </div>
        </div>
      )}
    </section>
  );
}
