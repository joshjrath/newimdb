"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/client/api";
import { useAction } from "../useAction";
import { plural } from "@/lib/domain/text";
import type { DuplicateGroup } from "@/lib/repo/duplicates";
import type { MergeReport } from "@/lib/repo/safeMerge";

export const LIBRARY_CHANGED = "library:changed";
const SOURCE: Record<string, string> = { letterboxd: "Letterboxd", imdb: "IMDb", manual: "added by you", backup: "backup" };
const MOVED_LABEL: Record<string, string> = {
  episodes: "episodes", episodeAssessments: "episode ratings/marks", episodeAssessmentsCombined: "episode marks combined", segments: "seasons", review: "review",
  list_item: "list entries", ranking_item: "ranking places", tier_item: "tier places", board_top: "board places", board_tier: "board tiers", release_rank: "release-year ranks",
  anticipation: "watchlist entry", arcs: "arcs", aliases: "aliases", watchLog: "rewatches", importRecords: "import records", genres: "genre choices",
};

function Preview({ report }: { report: MergeReport }) {
  const moved = Object.entries(report.moved).filter(([, n]) => n > 0);
  return (
    <div className="merge-preview">
      <p className="hint">Preview only, nothing has changed yet.</p>
      {moved.length > 0 ? (
        <p>Moves {moved.map(([k, n]) => `${n} ${MOVED_LABEL[k] ?? k}`).join(", ")} onto the kept copy.</p>
      ) : (
        <p>Nothing to move: the other copy has no ratings, lists or history of its own.</p>
      )}
      {report.conflicts.length > 0 && (
        <>
          <p>
            <b>{plural(report.conflicts.length, "value differs", "values differ")}.</b> The kept copy&apos;s value stays; the other is saved in Data health so you can switch.
          </p>
          <ul className="plain-list conflicts">
            {report.conflicts.slice(0, 8).map((c, i) => (
              <li key={i}>
                {c.field}
                {c.where ? ` (${c.where})` : ""}: keeps <b>{String(c.kept ?? "—")}</b>, saves <b>{String(c.other ?? "—")}</b>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * Titles that are in the library more than once. Copies linked by the same IMDb/TMDB id or
 * Letterboxd link can be merged together; name-only matches are suggestions you preview and
 * merge one at a time. Merging never discards a differing value: it's kept for review.
 */
export function DuplicatesPanel() {
  const router = useRouter();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [previews, setPreviews] = useState<Record<number, MergeReport>>({});
  const { busy, run } = useAction();

  const load = useCallback(async () => {
    try {
      setGroups((await api<{ groups: DuplicateGroup[] }>("/api/duplicates")).groups);
    } catch {}
  }, []);

  useEffect(() => {
    load();
    window.addEventListener(LIBRARY_CHANGED, load);
    return () => window.removeEventListener(LIBRARY_CHANGED, load);
  }, [load]);

  if (!groups?.length) return null;
  const certain = groups.filter((g) => g.certain);
  const suggested = groups.filter((g) => !g.certain);

  const merge = async (pick: DuplicateGroup[]) => {
    const n = pick.reduce((s, g) => s + g.remove.length, 0);
    if (!confirm(`Merge ${plural(n, "copy", "copies")} into ${plural(pick.length, "title", "titles")}? Everything linked to them moves over; differing values are kept for review. A backup is saved first.`)) return;
    const r = await run(
      () => api<{ result: { removed: number; conflicts: number; backup: string | null }; groups: DuplicateGroup[] }>("/api/duplicates", { body: { groups: pick.map((g) => ({ keepId: g.keep.id, removeIds: g.remove.map((x) => x.id) })) } }),
      { ok: (r) => `Merged ${plural(r.result.removed, "copy", "copies")}.${r.result.conflicts ? ` ${plural(r.result.conflicts, "value", "values")} to review in Data health.` : ""} Backup: ${r.result.backup}.` },
    );
    if (r) {
      setGroups(r.groups);
      setPreviews({});
      router.refresh();
    }
  };

  const preview = async (g: DuplicateGroup) => {
    const r = await run(() => api<{ preview: MergeReport }>("/api/duplicates", { body: { preview: { keepId: g.keep.id, removeId: g.remove[0].id } } }));
    if (r) setPreviews((p) => ({ ...p, [g.keep.id]: r.preview }));
  };

  const item = (g: DuplicateGroup) => (
    <li key={g.keep.id} className="dupe">
      <div className="dupe-line">
        <Link href={`/studio/${g.keep.id}`}>
          <b>{g.keep.title}</b>
        </Link>{" "}
        {g.keep.year ?? ""}{" "}
        <span className="hint">
          keeps the {SOURCE[g.keep.source] ?? g.keep.source} copy{g.keep.rating != null ? ` (★ ${g.keep.rating})` : ""}; folds in{" "}
          {g.remove.map((r) => `${r.title !== g.keep.title ? `“${r.title}” ` : ""}${SOURCE[r.source] ?? r.source}${r.year && r.year !== g.keep.year ? ` ${r.year}` : ""}${r.rating != null ? ` (★ ${r.rating})` : ""}`).join(", ")}
        </span>
      </div>
      <div className="dupe-actions">
        <button className="btn small" disabled={busy} onClick={() => preview(g)}>
          Preview
        </button>
        <button className="btn small primary" disabled={busy} onClick={() => merge([g])}>
          Merge
        </button>
      </div>
      {previews[g.keep.id] && <Preview report={previews[g.keep.id]} />}
    </li>
  );

  return (
    <section className="panel" aria-labelledby="dupes-h">
      <header>
        <h2 id="dupes-h">Duplicates</h2>
        <span className="hint">Each title should only be in your library once.</span>
      </header>
      {certain.length > 0 && (
        <>
          <h3>Same title, linked by id ({certain.length})</h3>
          <p className="muted">These share an IMDb/TMDB id or Letterboxd link.</p>
          <ul className="plain-list dupes">{certain.slice(0, 100).map(item)}</ul>
          <div>
            <button className="btn primary" disabled={busy} onClick={() => merge(certain)}>
              {busy ? "Working…" : `Merge all ${certain.length} linked`}
            </button>
          </div>
        </>
      )}
      {suggested.length > 0 && (
        <>
          <h3>Possible duplicates ({suggested.length})</h3>
          <p className="muted">Matched by name and year only, so they might be different titles (remakes, same-name films). Preview before merging. These are never merged automatically.</p>
          <ul className="plain-list dupes">{suggested.slice(0, 100).map(item)}</ul>
        </>
      )}
    </section>
  );
}
