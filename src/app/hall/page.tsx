import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { DepthNav } from "@/components/s4/depth/DepthNav";
import { HallAdd, HallBoard, SuggestionAdd } from "@/components/s4/depth/HallBoard";
import { SubjectChip } from "@/components/s4/depth/ui";
import { DEFAULT_CATEGORIES, hallSuggestions, listHall } from "@/lib/s4/depth/hall";
import { resolveSubjects } from "@/lib/s4/depth/reveal";
import { parseSubjects } from "@/lib/s4/depth/compare";

export const metadata = { title: "Hall of Fame" };
export const dynamic = "force-dynamic";

export default async function HallPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/hall");
  const sp = await searchParams;
  const { categories } = listHall();
  const suggestions = hallSuggestions();
  const names = [...new Set([...categories.map((c) => c.name), ...DEFAULT_CATEGORIES])];
  const add = sp.add ? parseSubjects(sp.add)[0] : undefined;
  const addCard = add ? resolveSubjects([add])[0] ?? null : null;
  const suggestCat = (s: { subject: string; mediaType?: string | null }) =>
    s.subject === "character" ? "Characters" : s.subject === "moment" ? "Moments" : ({ movie: "Films", tv: "Series", anime: "Anime", game: "Games", book: "Books", manga: "Manga & comics", comic: "Manga & comics" } as Record<string, string>)[s.mediaType ?? ""] ?? "All-time favourites";
  return (
    <Shell active="rankings">
      <header className="page-head">
        <div>
          <h1>Hall of Fame</h1>
          <p className="sub">Your hand-picked all-time favourites. Suggestions never replace or reorder your picks.</p>
        </div>
      </header>
      <DepthNav at="hall" />
      <HallBoard categories={categories} defaults={DEFAULT_CATEGORIES} />
      <HallAdd key={sp.add ?? "none"} categories={names} preset={add && addCard && !addCard.withheld ? { subject: add.subject, id: add.id, card: addCard } : undefined} />
      {suggestions.length > 0 && (
        <section className="panel dp-section" aria-labelledby="hs-h">
          <h2 id="hs-h">Suggestions from your records</h2>
          <p className="dp-small muted">Based on your 5★ ratings and favourites. Nothing is added unless you choose it.</p>
          <ul className="dp-list">
            {suggestions.map((s) => (
              <li key={`${s.card.subject}:${s.card.id}`}>
                <SubjectChip card={s.card} size="s"><span className="muted dp-small">{s.reason}</span><SuggestionAdd card={s.card} category={suggestCat(s.card)} /></SubjectChip>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Shell>
  );
}
