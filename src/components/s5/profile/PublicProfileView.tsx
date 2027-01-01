import type { PublicProfile, PublicSection } from "@/lib/s5/profile/projection";

/**
 * Renders the public profile projection — and nothing else. Used by /u, /p/<token> and the owner's
 * preview, so the preview is exactly what a visitor sees. No links into the private app.
 */
function Art({ src, alt, className }: { src: string | null; alt: string; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img className={className} src={src} alt={alt} loading="lazy" /> : <span className={`pp-art-fallback ${className ?? ""}`} aria-hidden="true">{alt.slice(0, 1)}</span>;
}

function Section({ s }: { s: PublicSection }) {
  switch (s.key) {
    case "titles":
    case "recent":
      return (
        <ol className="pp-posters">
          {s.items.map((t, k) => (
            <li key={k}>
              <Art src={t.image} alt={t.title} className="pp-poster" />
              <strong>{t.title}</strong>
              <small>{t.kind}{t.year ? ` · ${t.year}` : ""}{"when" in t && t.when ? ` · ${t.when}` : ""}</small>
            </li>
          ))}
        </ol>
      );
    case "franchises":
      return <ol className="pp-posters wide">{s.items.map((f, k) => <li key={k}><Art src={f.image} alt={f.name} className="pp-poster" /><strong>{f.name}</strong><small>{f.kind}</small></li>)}</ol>;
    case "characters":
      return <ol className="pp-faces">{s.items.map((c, k) => <li key={k}><Art src={c.image} alt={c.name} className="pp-face" /><strong>{c.name}</strong>{c.from && <small>{c.from}</small>}</li>)}</ol>;
    case "genres":
      return <ul className="pp-chips">{s.items.map((g, k) => <li key={k}>{g.name}</li>)}</ul>;
    case "rankings":
      return (
        <div className="pp-rankings">
          {s.items.map((b, k) => (
            <section key={k} className="pp-ranking">
              <h3>{b.name}</h3>
              <ol>{b.entries.map((e, n) => <li key={n}><span className="pp-rank">{n + 1}</span><Art src={e.image} alt={e.label} className="pp-thumb" /><span>{e.label}</span></li>)}</ol>
            </section>
          ))}
        </div>
      );
    case "achievements":
      return <ul className="pp-achievements">{s.items.map((a, k) => <li key={k}><span aria-hidden="true">◆</span> <strong>{a.title}</strong>{a.completed && <small> · {a.completed}</small>}</li>)}</ul>;
    case "collections":
      return (
        <ul className="pp-collections">
          {s.items.map((c, k) => (
            <li key={k}>
              <div className="pp-collage" aria-hidden="true">{c.images.map((src, n) => <Art key={n} src={src} alt="" className="pp-collage-img" />)}</div>
              <strong>{c.name}</strong>
              <small>{c.count} title{c.count === 1 ? "" : "s"}</small>
              {c.description && <p>{c.description}</p>}
            </li>
          ))}
        </ul>
      );
    case "reviews":
      return (
        <ul className="pp-reviews">
          {s.items.map((r, k) => (
            <li key={k}>
              <Art src={r.image} alt={r.title} className="pp-thumb tall" />
              <div>
                <h3>{r.title} <small>{r.kind}{r.year ? ` · ${r.year}` : ""}</small></h3>
                {r.rating != null && <span className="pp-stars" aria-label={`${r.rating} out of 5`}>{"★".repeat(Math.floor(r.rating))}{r.rating % 1 ? "½" : ""}</span>}
                {r.body ? r.body.split(/\n{2,}/).map((p, n) => <p key={n}>{p}</p>) : r.spoilerHidden ? <p className="pp-muted">This review contains spoilers, so its text isn't shown here.</p> : null}
              </div>
            </li>
          ))}
        </ul>
      );
    case "awards":
      return (
        <div className="pp-awards">
          {s.items.map((a, k) => (
            <section key={k}>
              <h3>{a.name}{a.year ? ` · ${a.year}` : ""}</h3>
              <dl>{a.winners.map((w, n) => <div key={n}><dt>{w.category}</dt><dd>{w.winner}</dd></div>)}</dl>
            </section>
          ))}
        </div>
      );
    case "stats":
      return <dl className="pp-stats">{s.items.map((x, k) => <div key={k}><dd>{x.value}</dd><dt>{x.label}</dt></div>)}</dl>;
    case "dna":
      return (
        <div className="pp-dna">
          <p>{s.summary}</p>
          <ul className="pp-chips">{s.loves.map((l, k) => <li key={k}>{l}</li>)}</ul>
        </div>
      );
  }
}

export function PublicProfileView({ profile: p, preview = false }: { profile: PublicProfile; preview?: boolean }) {
  const name = p.displayName || "An entertainment profile";
  return (
    <div className={`pp${preview ? " is-preview" : ""}`} style={{ ["--pp-accent" as string]: p.accent }}>
      <header className={`pp-hero${p.banner ? " has-banner" : ""}`}>
        {p.banner && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="pp-banner" src={p.banner} alt="" aria-hidden="true" />
        )}
        <div className="pp-id">
          {p.avatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="pp-avatar" src={p.avatar} alt="" />
          ) : (
            <span className="pp-avatar pp-avatar-fallback" aria-hidden="true">{name.slice(0, 1)}</span>
          )}
          <div>
            <span className="pp-kicker">Entertainment profile</span>
            <h1>{name}</h1>
            {p.bio && <p className="pp-bio">{p.bio}</p>}
          </div>
        </div>
      </header>
      {p.sections.length === 0 ? (
        <p className="pp-empty">Nothing here yet.</p>
      ) : (
        p.sections.map((s) => (
          <section key={s.key} className={`pp-section pp-s-${s.key}`} aria-label={s.heading}>
            <h2>{s.heading}</h2>
            <Section s={s} />
          </section>
        ))
      )}
    </div>
  );
}
