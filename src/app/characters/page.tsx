import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { getDb } from "@/lib/db";
import { isSpoilerFor, listCharacters } from "@/lib/repo/eco/ratings";
import { getSettings } from "@/lib/repo/eco/prefs";
import { CharactersBoard, type CharacterCard } from "@/components/eco/social/CharactersBoard";

export const metadata = { title: "Characters" };

/** How far you've got in each title, in the numbers first appearances use (as on the title hub). */
function progressSorts(mediaIds: number[]) {
  const db = getDb();
  const out = new Map<number, { sort: number | null; finished: boolean }>();
  if (!mediaIds.length) return out;
  const ids = JSON.stringify(mediaIds);
  const read = db.prepare(`SELECT u.media_id id, MAX(u.sort_key) s FROM reading_unit u JOIN reading_mark k ON k.unit_id = u.id WHERE k.state = 'read' AND u.kind IN ('chapter','issue') AND u.media_id IN (SELECT value FROM json_each(?)) GROUP BY u.media_id`).all(ids) as { id: number; s: number }[];
  const eps = db.prepare(`SELECT s.media_id id, COUNT(*) n FROM segment s JOIN episode e ON e.segment_id = s.id JOIN episode_assessment a ON a.episode_id = e.id WHERE a.state = 'watched' AND s.media_id IN (SELECT value FROM json_each(?)) GROUP BY s.media_id`).all(ids) as { id: number; n: number }[];
  const done = new Set((db.prepare(`SELECT media_id id FROM review WHERE status = 'completed' AND media_id IN (SELECT value FROM json_each(?))`).all(ids) as { id: number }[]).map((r) => r.id));
  const r = new Map(read.map((x) => [x.id, x.s]));
  const e = new Map(eps.map((x) => [x.id, x.n]));
  for (const id of mediaIds) out.set(id, { sort: r.get(id) ?? (e.get(id) || null), finished: done.has(id) });
  return out;
}

export default async function CharactersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/characters");
  const reveal = (await searchParams).spoilers === "1";
  const chars = listCharacters();
  const settings = getSettings();
  const prog = progressSorts([...new Set(chars.flatMap((c) => c.appearances.map((a) => a.mediaId)))]);
  const cards: CharacterCard[] = chars.map((c) => {
    const appearances = c.appearances.map((a) => {
      const p = prog.get(a.mediaId);
      return { ...a, spoiler: settings.spoilerShield && !p?.finished && isSpoilerFor(c, a.mediaId, p?.sort ?? null) };
    });
    const spoiler = appearances.length > 0 && appearances.every((a) => a.spoiler);
    // Spoilers are removed on the server (not just blurred), unless you ask to see them.
    if (reveal) return { ...c, appearances, spoiler };
    const safe = appearances.map((a) => (a.spoiler ? { ...a, firstAppearance: null, firstSort: null } : a));
    return spoiler ? { ...c, name: "Hidden character", imageUrl: null, description: null, note: "", appearances: safe, spoiler } : { ...c, appearances: safe, spoiler };
  });
  return (
    <Shell active="rankings">
      <header className="page-head">
        <div>
          <h1>Characters</h1>
          <p className="sub">Your favourites and ratings across every format. Characters you haven&apos;t reached yet stay hidden{settings.spoilerShield ? "" : " (spoiler shield is off in Settings)"}.</p>
        </div>
      </header>
      <CharactersBoard initial={cards} revealed={reveal} hiddenCount={cards.filter((c) => c.spoiler).length} />
    </Shell>
  );
}
