import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { ManageTable } from "@/components/studio/ManageTable";
import { countMedia, listMedia } from "@/lib/repo/media";
import { parseListQuery } from "@/lib/listQuery";
import { plural } from "@/lib/domain/text";
import { listPeople } from "@/lib/repo/people";
import { listGenres } from "@/lib/repo/genres";

export const metadata = { title: "Studio" };

export default async function StudioPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/studio");
  const query = parseListQuery(await searchParams, { sort: "added", pageSize: 50 });
  const data = listMedia(query);
  const counts = countMedia();
  const people = listPeople();
  const genres = listGenres();
  const withName = query.alone
    ? "nobody (alone)"
    : query.withPeople?.length
    ? query.withPeople.map((id) => people.find((p) => p.id === id)?.name).filter(Boolean).join(" and ")
    : undefined;
  return (
    <Shell active="studio">
      <div className="page-head">
        <div>
          <h1>Studio</h1>
          <p className="hint">
            {withName
              ? `${plural(data.total, "title", "titles")} watched with ${withName}.`
              : `${plural(counts.total, "entry", "entries")}: ${counts.movie} movies, ${counts.tv} TV shows, ${counts.anime} anime.`}
          </p>
        </div>
        <div className="studio-head-actions">
          <Link className="btn ghost" href="/studio/recently-deleted">Recently deleted</Link>
          <Link className="btn primary" href={`/studio/new${query.type ? `?type=${query.type}` : ""}`}>Add title</Link>
        </div>
      </div>
      <ManageTable
        items={data.items.map((m) => ({
          id: m.id,
          title: m.title,
          year: m.year,
          type: m.type,
          rating: m.review.rating,
          status: m.review.status,
          featured: m.review.featured,
          updatedAt: m.updatedAt,
          source: m.review.source,
          tags: m.tags,
          people: m.people.map((p) => p.name),
          progress: m.progress ? `${m.progress.watched}/${m.progress.denominator}` : null,
        }))}
        total={data.total}
        page={data.page}
        pageSize={data.pageSize}
        filters={{ type: query.type ?? "", status: query.status ?? "", q: query.q ?? "", sort: query.sort ?? "added", with: query.alone ? "alone" : query.withPeople?.join(",") ?? "", genre: query.genre ? String(query.genre) : "" }}
        genres={genres.map(({ id, name }) => ({ id, name }))}
        people={people.map(({ id, name }) => ({ id, name }))}
      />
    </Shell>
  );
}
