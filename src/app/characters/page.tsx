import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { Pager, pageCount } from "@/components/Pager";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { posterSrc } from "@/lib/posterSrc";
import { getSettings } from "@/lib/repo/eco/prefs";
import { characterLeaderboard, LEADERBOARDS, listCharacterItems, type BoardKey, type Role } from "@/lib/s4/depth/characters";
import { MEDIA_TYPES, TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { all } from "@/lib/repo/eco/util";
import { getDb } from "@/lib/db";
import { AddCharacter } from "@/components/s4/depth/CharacterEditor";

export const metadata = { title: "Characters" };
export const dynamic = "force-dynamic";

const ROLES: [Role, string][] = [["protagonist", "Protagonists"], ["antagonist", "Antagonists"], ["supporting", "Supporting"], ["minor", "Minor"], ["other", "Other"]];

export default async function CharactersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/characters");
  const sp = await searchParams;
  const settings = getSettings();
  const franchises = all<{ id: number; name: string }>(getDb(), `SELECT id, name FROM franchise ORDER BY name COLLATE NOCASE LIMIT 200`);
  const franchiseId = Number(sp.franchise) || undefined;

  if (sp.view === "boards") {
    const key = (LEADERBOARDS.some((b) => b.key === sp.board) ? sp.board : "all") as BoardKey;
    const rows = characterLeaderboard(key, { franchiseId });
    const meta = LEADERBOARDS.find((b) => b.key === key)!;
    return (
      <Shell active="rankings">
        <header className="page-head">
          <div>
            <h1>Character leaderboards</h1>
            <p className="sub">Your opinion, not canon: ranked by your own ratings and criteria scores, with your Arena record alongside.</p>
          </div>
          <Link className="btn small" href="/arena?subject=character">Rank in the Arena</Link>
        </header>
        <DepthNav at="leaderboards" />
        <div className="toolbar dp-toolbar">
          <div className="chips" role="group" aria-label="Leaderboard">
            {LEADERBOARDS.map((b) => (
              <Link key={b.key} className="chip" aria-current={b.key === key ? "true" : undefined} href={`/characters?view=boards&board=${b.key}${franchiseId ? `&franchise=${franchiseId}` : ""}`}>{b.label}</Link>
            ))}
          </div>
          {franchises.length > 0 && (
            <form className="dp-inline-form" action="/characters">
              <input type="hidden" name="view" value="boards" />
              <input type="hidden" name="board" value={key} />
              <label className="visually-hidden" htmlFor="lb-fr">Franchise</label>
              <select id="lb-fr" className="select small" name="franchise" defaultValue={franchiseId ?? ""}>
                <option value="">All franchises</option>
                {franchises.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              <button className="btn small" type="submit">Show</button>
            </form>
          )}
        </div>
        <p className="muted dp-note">{meta.blurb}.</p>
        {rows.length === 0 ? (
          <div className="panel empty-panel">
            <h2>Nothing ranked here yet</h2>
            <p className="muted">{key === "all" ? "Rate characters on their pages" : "Score characters on the matching criterion"} (or pick between them in the Arena) and they&apos;ll appear here.</p>
          </div>
        ) : (
          <ol className="dp-board panel">
            {rows.map((r) => (
              <li key={r.id}>
                <span className="dp-rank">{r.rank}</span>
                <span className="dp-thumb s" aria-hidden="true">{r.imageUrl ? <img src={posterSrc(r.imageUrl) ?? ""} alt="" loading="lazy" /> : <span className="dp-thumb-ph">{r.name.slice(0, 1)}</span>}</span>
                <Link href={`/characters/${r.id}`} className="dp-board-name"><strong>{r.name}</strong>{r.sub && <span className="muted"> · {r.sub}</span>}</Link>
                <span className="dp-board-val">{r.value != null ? `${r.value}★` : "—"}{r.arena != null && <span className="muted"> · Arena {r.arena}</span>}</span>
              </li>
            ))}
          </ol>
        )}
      </Shell>
    );
  }

  const page = Math.max(1, Number(sp.page) || 1);
  const role = ROLES.some(([r]) => r === sp.role) ? (sp.role as Role) : undefined;
  const kind = (MEDIA_TYPES as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as MediaType) : undefined;
  const reveal = sp.spoilers === "1";
  const list = listCharacterItems({ q: sp.q, favorites: sp.fav === "1", role, kind, franchiseId, page, reveal });
  const qs = (p: number) => {
    const u = new URLSearchParams(Object.entries({ ...sp, page: String(p) }).filter(([, v]) => v != null && v !== "") as [string, string][]);
    return `/characters?${u}`;
  };
  return (
    <Shell active="rankings">
      <header className="page-head">
        <div>
          <h1>Characters</h1>
          <p className="sub">Every format, with aliases and distinct versions. Characters you haven&apos;t reached stay hidden{settings.spoilerShield ? "" : " (spoiler shield is off in Settings)"}.</p>
        </div>
        <AddCharacter />
      </header>
      <DepthNav at="characters" />
      <form className="toolbar panel dp-toolbar" action="/characters" role="search">
        <label className="grow">
          <span className="visually-hidden">Search characters</span>
          <input className="input" type="search" name="q" defaultValue={sp.q ?? ""} placeholder="Name or alias" />
        </label>
        <label className="visually-hidden" htmlFor="ch-role">Role</label>
        <select id="ch-role" className="select small" name="role" defaultValue={role ?? ""}>
          <option value="">Any role</option>
          {ROLES.map(([r, l]) => <option key={r} value={r}>{l}</option>)}
        </select>
        <label className="visually-hidden" htmlFor="ch-kind">Format</label>
        <select id="ch-kind" className="select small" name="kind" defaultValue={kind ?? ""}>
          <option value="">All formats</option>
          {MEDIA_TYPES.map((k) => <option key={k} value={k}>{TYPE_LABEL[k]}</option>)}
        </select>
        {franchises.length > 0 && (
          <>
            <label className="visually-hidden" htmlFor="ch-fr">Franchise</label>
            <select id="ch-fr" className="select small" name="franchise" defaultValue={franchiseId ?? ""}>
              <option value="">All franchises</option>
              {franchises.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </>
        )}
        <label className="chip dp-check"><input type="checkbox" name="fav" value="1" defaultChecked={sp.fav === "1"} /> ♥ Favourites</label>
        <button className="btn small" type="submit">Filter</button>
      </form>
      {list.hidden > 0 && (
        <p className="notice">
          {reveal ? (
            <>Showing {list.hidden} character{list.hidden === 1 ? "" : "s"} from beyond where you&apos;ve got to. <Link href="/characters">Hide spoilers again</Link></>
          ) : (
            <>{list.hidden} character{list.hidden === 1 ? " is" : "s are"} hidden because they appear after where you&apos;ve got to (or where they first appear isn&apos;t known yet). <Link href="/characters?spoilers=1">Show them (spoilers)</Link></>
          )}
        </p>
      )}
      {list.items.length === 0 ? (
        <div className="panel empty-panel">
          <h2>{sp.q || role || kind || sp.fav ? "No characters match" : "No characters yet"}</h2>
          <p className="muted">Add characters from a title page or with “Add a character”. Ratings and criteria you give them are your opinion and stay private.</p>
        </div>
      ) : (
        <ul className="dp-grid" aria-label="Characters">
          {list.items.map((c) => (
            <li key={c.id} className="dp-card card">
              <Link href={`/characters/${c.id}${reveal ? "?spoilers=1" : ""}`} className="dp-card-link">
                <span className="dp-card-img" aria-hidden="true">{c.imageUrl ? <img src={posterSrc(c.imageUrl) ?? ""} alt="" loading="lazy" decoding="async" /> : <span className="dp-thumb-ph">{c.name.slice(0, 1)}</span>}</span>
                <span className="dp-card-body">
                  <strong>{c.favorite ? "♥ " : ""}{c.name}</strong>
                  {c.versionLabel && <span className="pill">{c.versionLabel}</span>}
                  {c.aliases.length > 0 && <span className="muted dp-small">aka {c.aliases.slice(0, 2).join(", ")}</span>}
                  <span className="muted dp-small">{c.titles.slice(0, 2).map((t) => t.title).join(" · ") || "No titles yet"}</span>
                  <span className="dp-small">{c.rating != null ? `${c.rating}★ (yours)` : ""}{c.roles.length ? ` ${c.roles.join(", ")}` : ""}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Pager page={list.page} pages={pageCount(list.total, list.pageSize)} href={qs} label="Characters pages" />
    </Shell>
  );
}
