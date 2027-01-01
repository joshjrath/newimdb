import { Suspense } from "react";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { RankingsBoard, type Target } from "@/components/rankings/RankingsBoard";
import { getRankings } from "@/lib/repo/rankings";
import { getBoard, listBoards } from "@/lib/repo/boards";
import { listLists } from "@/lib/repo/lists";
import { listGenres } from "@/lib/repo/genres";
import { MEDIA_TYPES, type MediaType } from "@/lib/domain/types";
import Link from "next/link";
import { ReleaseRanking } from "@/components/rankings/ReleaseRanking";
import { getReleaseRanking, releaseYears } from "@/lib/repo/releaseRanking";
import { getSubjectBoard, listSubjectBoards } from "@/lib/repo/eco/subjectBoards";
import { SubjectBoards } from "@/components/eco/social/SubjectBoards";

function RankNav({ at }: { at: "titles" | "boards" }) {
  return (
    <nav className="seg rank-top-nav" aria-label="What to rank">
      <Link href="/rankings" aria-current={at === "titles" ? "page" : undefined}>Titles</Link>
      <Link href="/rankings?view=boards" aria-current={at === "boards" ? "page" : undefined}>Characters, seasons &amp; more</Link>
      <Link href="/characters">Characters</Link>
    </nav>
  );
}

export const metadata = { title: "Rankings" };

export default async function RankingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireOwnerPage("/rankings");
  const sp = await searchParams;
  if (sp.view === "boards") {
    const boards = listSubjectBoards();
    const id = Number(sp.board);
    const open = boards.some((b) => b.id === id) ? getSubjectBoard(id) : boards[0] ? getSubjectBoard(boards[0].id) : null;
    return (
      <Shell active="rankings">
        <header className="page-head">
          <div>
            <h1>Rankings</h1>
            <p className="sub">Rank what isn't a title: characters, seasons, episodes, arcs, franchises, chapters and playthroughs.</p>
          </div>
        </header>
        <RankNav at="boards" />
        <SubjectBoards boards={boards} open={open} />
      </Shell>
    );
  }
  if (sp.view === "releases") {
    // default: this year if you've seen anything from it, else your latest year
    const now = new Date().getUTCFullYear();
    const years = releaseYears();
    const asked = Number(sp.year);
    const year = Number.isInteger(asked) && asked >= 1870 && asked <= 2200 ? asked : years.some((y) => y.year === now) || !years.length ? now : years[0].year;
    const m = Number(sp.month);
    return (
      <Shell active="rankings">
        <header className="page-head">
          <div>
            <h1>Rankings</h1>
            <p className="sub">The movies released each year, ranked by your rating, whenever you watched them.</p>
          </div>
        </header>
        <div className="rank-page">
          <div className="rank-switch">
            <nav className="seg" aria-label="Built-in rankings">
              <Link href="/rankings?kind=movie" className="cat-movies">Movies</Link>
              <Link href="/rankings?kind=tv" className="cat-tv">TV Shows</Link>
              <Link href="/rankings?kind=anime" className="cat-anime">Anime</Link>
              <Link href="/rankings?view=releases" className="rank-releases-tab" aria-current="page">📅 By release year</Link>
            </nav>
          </div>
          <ReleaseRanking key={year} initial={getReleaseRanking(year)} month={Number.isInteger(m) && m >= 1 && m <= 12 ? m : null} />
        </div>
      </Shell>
    );
  }
  const boards = listBoards();
  const boardView = sp.board && boards.some((b) => b.id === Number(sp.board)) ? getBoard(Number(sp.board)) : null;
  const kind = (MEDIA_TYPES as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as MediaType) : "movie";
  const target: Target = boardView ? { board: boardView.board } : { kind };
  const view = boardView ?? getRankings(kind);
  const mode = sp.mode === "tiers" || sp.mode === "top" ? sp.mode : (boardView?.board.mode ?? "top");
  return (
    <Shell active="rankings">
      <header className="page-head">
        <div>
          <h1>Rankings</h1>
          <p className="sub">Your all-time order and tier lists for every format, and rankings of your own: from a list, a genre, or anything you pick.</p>
        </div>
      </header>
      <RankNav at="titles" />
      <Suspense fallback={null}>
        <RankingsBoard
          key={boardView ? `b${boardView.board.id}` : kind}
          initial={view}
          target={target}
          mode={mode}
          boards={boards}
          lists={listLists().map((l) => ({ id: l.id, name: l.name }))}
          genres={listGenres().map((g) => ({ id: g.id, name: g.name }))}
        />
      </Suspense>
    </Shell>
  );
}
