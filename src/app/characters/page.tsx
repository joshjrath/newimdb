import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { progressFor } from "@/lib/spoiler/shield";
import { isSpoilerFor, listCharacters } from "@/lib/repo/eco/ratings";
import { getSettings } from "@/lib/repo/eco/prefs";
import { CharactersBoard, type CharacterCard } from "@/components/eco/social/CharactersBoard";

export const metadata = { title: "Characters" };

export default async function CharactersPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/characters");
  const reveal = (await searchParams).spoilers === "1";
  const chars = listCharacters();
  const settings = getSettings();
  const prog = progressFor(chars.flatMap((c) => c.appearances.map((a) => a.mediaId)));
  const cards: CharacterCard[] = chars.map((c) => {
    const appearances = c.appearances.map((a) => {
      const p = prog.get(a.mediaId);
      return { ...a, spoiler: isSpoilerFor(c, a.mediaId, p, settings.spoilerShield) };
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
