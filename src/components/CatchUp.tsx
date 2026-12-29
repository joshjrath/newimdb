"use client";

import { useEffect, useState } from "react";
import { api, posterSrc } from "@/lib/client/api";
import { formatDate } from "@/lib/format";
import type { Recap } from "@/lib/repo/recap";

function ago(iso: string | null): string | null {
  if (!iso) return null;
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days < 1) return "today";
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30.4);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} ago`;
  const y = Math.floor(months / 12), mo = months % 12;
  return `${y} year${y === 1 ? "" : "s"}${mo ? ` ${mo} month${mo === 1 ? "" : "s"}` : ""} ago`;
}

const stars = (r: number) => "★".repeat(Math.floor(r)) + (r % 1 ? "½" : "");

/**
 * "Catch me up": coming back to a show after a while. Recap videos and the story so far, cut at the
 * last episode you watched so nothing ahead of you is spoiled (see lib/repo/recap).
 */
export function CatchUp({ mediaId, lastWatchedAt, lastCode }: { mediaId: number; lastWatchedAt: string | null; lastCode: string }) {
  const [open, setOpen] = useState(false);
  const [recap, setRecap] = useState<Recap | null>(null);
  const [failed, setFailed] = useState(false);
  const long = lastWatchedAt ? Date.now() - Date.parse(lastWatchedAt) > 60 * 86_400_000 : false;

  useEffect(() => {
    if (!open || recap) return;
    api<{ recap: Recap | null }>(`/api/media/${mediaId}/recap`).then((r) => setRecap(r.recap), () => setFailed(true));
  }, [open, recap, mediaId]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <div className={`catchup-bar${long ? " long" : ""}`}>
        <span>
          {long ? <b>Been a while?</b> : <b>Need a refresher?</b>} You last watched {lastCode}
          {lastWatchedAt && <> {ago(lastWatchedAt)}</>}.
        </span>
        <button type="button" className="btn primary" onClick={() => setOpen(true)}>⟲ Catch me up</button>
      </div>
      {open && (
        <div className="as-sheet-bg" onClick={() => setOpen(false)}>
          <div className="catchup panel" role="dialog" aria-modal="true" aria-label="Catch me up" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="catchup-x" aria-label="Close" onClick={() => setOpen(false)}>×</button>
            {!recap && !failed && <p className="hint">Gathering your recap…</p>}
            {failed && <p className="hint">Couldn&apos;t load the recap. Try again in a moment.</p>}
            {recap && <RecapBody r={recap} />}
          </div>
        </div>
      )}
    </>
  );
}

function RecapBody({ r }: { r: Recap }) {
  const last = r.story.length - 1;
  return (
    <>
      <header className="catchup-head">
        <h2>Catch me up: {r.title}</h2>
        {r.lastWatched && (
          <p>
            You stopped at <b>{r.lastWatched.code}</b>
            {r.lastWatched.title && <> · “{r.lastWatched.title}”</>}
            {r.lastWatched.watchedAt && <> · {formatDate(r.lastWatched.watchedAt)} ({ago(r.lastWatched.watchedAt)})</>}.
            {r.next && <> Next up: <b>{r.next.code}</b>.</>}
          </p>
        )}
        <p className="catchup-shield">
          🛡 Spoiler-safe: nothing here goes past {r.lastWatched?.code ?? "where you are"}.
          {r.cutoff && r.next && <> Every video was uploaded before {r.next.code} {r.next.aired ? <>aired ({formatDate(r.cutoff)})</> : <>was out</>}, so it can&apos;t show it.</>}
          {r.cutoff && !r.next && <> You&apos;re caught up, so there&apos;s nothing ahead to spoil.</>}
        </p>
      </header>

      <section className="catchup-videos" aria-label="Recap videos">
        <h3>Recap videos</h3>
        {r.videoStatus === "ok" && (
          <ul>
            {r.videos.map((v) => (
              <li key={v.id}>
                <a href={`https://www.youtube.com/watch?v=${v.id}`} target="_blank" rel="noopener noreferrer">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {v.thumb ? <img src={posterSrc(v.thumb)!} alt="" loading="lazy" /> : <span className="catchup-thumb" />}
                  <span className="catchup-vt">{v.title}</span>
                  <small>{v.channel} · {formatDate(v.publishedAt)} · {v.covers}</small>
                </a>
              </li>
            ))}
          </ul>
        )}
        {r.videoStatus === "none" && <p className="hint">No recap videos turned up from before {r.next?.code ?? "now"}. The story below has you covered.</p>}
        {r.videoStatus === "no-key" && (
          <p className="hint">Recap videos need a YouTube key: add <code>YOUTUBE_API_KEY</code> (a free YouTube Data API key) to the site&apos;s settings on Railway. The story below works without it.</p>
        )}
        {r.videoStatus === "no-date" && (
          <p className="hint">
            We don&apos;t know when {r.next?.code ?? "the next episode"} aired, so we can&apos;t promise a video wouldn&apos;t spoil it. No videos rather than a risky search; refresh the show&apos;s episodes to pick up its dates.
          </p>
        )}
        {r.videoStatus === "error" && <p className="hint">YouTube didn&apos;t answer. Try again later.</p>}
      </section>

      <section className="catchup-story" aria-label="The story so far">
        <h3>The story so far</h3>
        {r.withSummary === 0 && <p className="hint">There are no episode summaries for this show, only the list of what you watched and how you rated it.</p>}
        {r.story.map((s, i) => (
          <details key={s.label} open={i === last}>
            <summary>
              <b>{s.label}</b> <span className="hint">{s.complete ? `all ${s.episodes.length} episodes` : `${s.episodes.length} episode${s.episodes.length === 1 ? "" : "s"} so far`}</span>
            </summary>
            <ol>
              {s.episodes.map((e) => (
                <li key={e.code}>
                  <div className="catchup-ep">
                    <b>{e.code}</b> {e.title}
                    {e.rating != null && <span className="catchup-rate" title="Your rating">{stars(e.rating)}</span>}
                    {e.favorite && <span title="One of your favourites"> ♥</span>}
                  </div>
                  {e.overview && <p>{e.overview}</p>}
                </li>
              ))}
            </ol>
          </details>
        ))}
      </section>
    </>
  );
}
