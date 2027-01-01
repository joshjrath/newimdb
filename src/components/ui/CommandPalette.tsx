"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { api, posterSrc } from "@/lib/client/api";
import { mediaHref } from "@/lib/domain/links";
import { TYPE_LABEL, type MediaType } from "@/lib/domain/types";
import { Icon } from "./Icon";

type DeptLite = { key: string; label: string; href: string; blurb: string; icon: string; words?: string; dept?: string };
type Hit = { id: number; type: MediaType; title: string; year: number | null; posterUrl: string | null; status?: string };
type Row =
  | { kind: "title"; id: string; hit: Hit }
  | { kind: "go"; id: string; label: string; sub: string; href: string; icon: string };

const OPEN_EVENT = "palette:open";
/** `#capture` opens the Quick Capture sheet instead of navigating. */
const CAPTURE = "#capture";
const ACTIONS: { label: string; sub: string; href: string; icon: string; words: string }[] = [
  { label: "Quick capture", sub: "Mark an episode, log a film, a chapter, a session, a rating or a moment", href: CAPTURE, icon: "M12 5v14 M5 12h14", words: "capture log mark watched episode chapter session rate rating moment note quick today" },
  { label: "Write in your journal", sub: "A new journal entry", href: "/journal/new", icon: "M6 3h11a2 2 0 012 2v16H8a2 2 0 01-2-2z M10 7h6 M10 11h6", words: "journal write entry reflection new" },
  { label: "Start a tournament", sub: "A bracket of titles, characters or franchises", href: "/arena/tournaments", icon: "M8 4h8v6a4 4 0 01-8 0z M12 14v3 M8 20h8", words: "tournament bracket new start" },
  { label: "Start a draft", sub: "A fantasy draft", href: "/arena/drafts", icon: "M8 4h8v6a4 4 0 01-8 0z M12 14v3 M8 20h8", words: "draft fantasy new start" },
  { label: "Find something to watch", sub: "Recommendations from your ratings", href: "/recommended", icon: "M12 3a9 9 0 100 18 9 9 0 000-18z M15.5 8.5l-2 5-5 2 2-5z", words: "watch tonight recommend what should i watch find something" },
  { label: "Add a title", sub: "Movie, show, anime, game, book, manga or comic", href: "/studio/new", icon: "M12 5v14 M5 12h14", words: "add new create log" },
  { label: "Import & backup", sub: "Letterboxd, IMDb, JSON backup, full backup", href: "/studio/import", icon: "M12 4v12 M7 11l5 5 5-5 M5 20h14", words: "import export backup restore letterboxd imdb" },
  { label: "Data health", sub: "Merges, duplicates and conflicts to review", href: "/studio/health", icon: "M3 12h4l3-7 4 14 3-7h4", words: "duplicates merge conflicts health" },
  { label: "Settings", sub: "Background jobs, password, appearance", href: "/studio/settings", icon: "M12 8a4 4 0 100 8 4 4 0 000-8z", words: "settings jobs preferences" },
  { label: "Movies", sub: "Library", href: "/watch/movies", icon: "M4 5h16v14H4z", words: "movies films library" },
  { label: "TV Shows", sub: "Library", href: "/watch/tv", icon: "M3 7h18v12H3z", words: "tv shows series library" },
  { label: "Anime", sub: "Library", href: "/watch/anime", icon: "M12 3l2.2 5.6L20 9.3l-4.4 3.9L17 19l-5-3-5 3 1.4-5.8L4 9.3l5.8-.7z", words: "anime library" },
  { label: "Games", sub: "Library", href: "/watch/games", icon: "M6 9h12a4 4 0 014 4v1a3 3 0 01-5.4 1.8L15 14H9l-1.6 1.8A3 3 0 012 14v-1a4 4 0 014-4z", words: "games video games playing library" },
  { label: "Books", sub: "Library", href: "/watch/books", icon: "M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2z", words: "books reading novels library" },
  { label: "Manga", sub: "Library", href: "/watch/manga", icon: "M5 4h14v16H5z M9 4v16", words: "manga chapters volumes reading library" },
  { label: "Comics", sub: "Library", href: "/watch/comics", icon: "M4 4h16v16H4z M4 12h16 M12 4v8", words: "comics issues graphic novels reading library" },
  { label: "All media", sub: "Every kind in one library", href: "/watch/all", icon: "M4 4h7v7H4z M13 4h7v7h-7z M4 13h7v7H4z M13 13h7v7h-7z", words: "all media everything library" },
  { label: "Queue", sub: "What's next, and what to do tonight", href: "/queue", icon: "M4 6h16 M4 12h16 M4 18h10", words: "queue up next tonight backlog travel" },
  { label: "Calendar", sub: "Releases, your plans and what you did", href: "/calendar", icon: "M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4", words: "calendar releases plans schedule ics" },
  { label: "Diary", sub: "Everything you logged, day by day", href: "/diary", icon: "M6 3h12v18H6z M9 8h6 M9 12h6", words: "diary log history journal" },
];

const ASK_ICON = "M4 5h16v11H9l-5 4z M8 10h8";
const looksLikeQuestion = (t: string) => /\?$|^(what|which|who|how|when|where|why|should|can|could|is|are|do|did|decide|build|plan|show|find|help)\b/i.test(t.trim());

/** Opens the palette from anywhere. */
export function openPalette() {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

/** A button that opens global search: the wide box in the top bar, or a tab on phones. */
export function SearchTrigger({ variant }: { variant: "bar" | "tab" }) {
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  if (variant === "tab")
    return (
      <button type="button" className="tab-search" onClick={openPalette} aria-label="Search">
        <Icon d="M11 4a7 7 0 100 14 7 7 0 000-14z M20 20l-4-4" size={22} />
        Search
      </button>
    );
  return (
    <button type="button" className="search-trigger" onClick={openPalette} aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}>
      <Icon d="M11 4a7 7 0 100 14 7 7 0 000-14z M20 20l-4-4" size={16} />
      <span>Search titles, places, actions…</span>
      <kbd>{mac ? "⌘" : "Ctrl"} K</kbd>
    </button>
  );
}

/**
 * Global search and quick navigation (⌘K / Ctrl+K, or "/" when not typing). Titles from your
 * library, departments and common actions, all by keyboard. Opens instantly — no animation —
 * because it's used many times a day.
 */
export function CommandPalette({ departments }: { departments: DeptLite[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  // The term the current hits answer: "No titles match" only once the search for this term has come back.
  const [hitsFor, setHitsFor] = useState("");
  const [recent, setRecent] = useState<Hit[]>([]);
  const [active, setActive] = useState(0);
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.platform)), []);
  const router = useRouter();
  const listId = useId();

  const open = useCallback(() => {
    const d = ref.current;
    if (!d || d.open) return;
    d.showModal();
    setQ("");
    setActive(0);
    requestAnimationFrame(() => input.current?.focus());
    // Recently touched titles, so the palette is useful before typing.
    api<{ items: Hit[] }>(`/api/media?pageSize=6&sort=recent`).then((r) => setRecent(r.items ?? []), () => {});
  }, []);
  const close = () => ref.current?.close();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName));
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (ref.current?.open) close();
        else open();
      } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_EVENT, open);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(OPEN_EVENT, open);
    };
  }, [open]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setHitsFor(term); return setHits([]); }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      api<{ items: Hit[] }>(`/api/media?q=${encodeURIComponent(term)}&pageSize=8&sort=recent`, { signal: ctl.signal }).then((r) => { setHits(r.items ?? []); setHitsFor(term); }, () => {});
    }, 140);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  const rows: Row[] = useMemo(() => {
    const term = q.trim().toLowerCase();
    const titles = (term.length >= 2 ? hits : recent).map((hit) => ({ kind: "title" as const, id: `t${hit.id}`, hit }));
    const places = [
      ...ACTIONS.slice(0, 5),
      ...departments.map((d) => ({ label: d.label, sub: d.dept && d.dept !== d.label ? `${d.dept} · ${d.blurb}` : d.blurb, href: d.href, icon: d.icon, words: d.words ?? `${d.label} ${d.blurb}`.toLowerCase() })),
      ...ACTIONS.slice(5),
    ]
      .filter((a, i, xs) => xs.findIndex((b) => b.href === a.href) === i)
      .filter((a) => !term || a.label.toLowerCase().includes(term) || term.split(/\s+/).every((w) => a.words.includes(w)))
      .slice(0, term ? 8 : 8)
      .map((a) => ({ kind: "go" as const, id: `g${a.href}`, label: a.label, sub: a.sub, href: a.href, icon: a.icon }));
    const ask: Row = { kind: "go", id: "gask", label: `Ask the Assistant: “${q.trim()}”`, sub: "Answered from your own records", href: `/assistant?from=palette&q=${encodeURIComponent(q.trim())}`, icon: ASK_ICON };
    // A question goes first; a plain search term keeps titles first and offers Ask after them.
    const all: Row[] = term.length >= 2 && looksLikeQuestion(term) ? [ask, ...titles, ...places] : [...titles, ...places];
    if (term.length >= 2 && !looksLikeQuestion(term)) all.push(ask);
    if (term.length >= 2) all.push({ kind: "go", id: "gsearch", label: `Search everything for “${q.trim()}”`, sub: "Characters, episodes, journal, moments, tournaments, wiki, memories…", href: `/search?q=${encodeURIComponent(q.trim())}`, icon: "M11 4a7 7 0 100 14 7 7 0 000-14z M20 20l-4-4" });
    return all;
  }, [q, hits, recent, departments]);

  useEffect(() => setActive((a) => Math.min(a, Math.max(0, rows.length - 1))), [rows.length]);

  const go = (r: Row | undefined) => {
    if (!r) return;
    close();
    if (r.kind === "go" && r.href === CAPTURE) return void window.dispatchEvent(new Event("specular:capture"));
    router.push(r.kind === "title" ? mediaHref(r.hit) : r.href);
  };

  const term = q.trim();
  const titleCount = rows.filter((r) => r.kind === "title").length;
  return (
    <dialog
      ref={ref}
      className="palette"
      aria-label="Search and go"
      onClick={(e) => e.target === ref.current && close()}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActive((a) => (a + 1) % Math.max(1, rows.length));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setActive((a) => (a - 1 + rows.length) % Math.max(1, rows.length));
        } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          go(rows[active]);
        }
      }}
    >
      <div className="palette-box">
        <div className="palette-input">
          <Icon d="M11 4a7 7 0 100 14 7 7 0 000-14z M20 20l-4-4" />
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            placeholder="Search your library, or type a place…"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={rows[active] ? `${listId}-${rows[active].id}` : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="palette-esc" onClick={close} aria-label="Close search">
            Esc
          </button>
        </div>
        <ul className="palette-list" id={listId} role="listbox" aria-label="Results">
          {rows.map((r, i) => {
            const off = rows[0]?.id === "gask" ? 1 : 0;
            const header =
              r.id === "gask" ? (off ? "Ask" : null) : i === off && titleCount ? (term.length >= 2 ? "Titles" : "Recently active") : i === titleCount + off ? (term ? "Places & actions" : "Go to") : null;
            return (
              <li key={r.id} role="presentation">
                {header && <div className="palette-h" aria-hidden="true">{header}</div>}
                <div
                  id={`${listId}-${r.id}`}
                  role="option"
                  aria-selected={i === active}
                  className="palette-row"
                  onMouseMove={() => setActive(i)}
                  onClick={() => go(r)}
                >
                  {r.kind === "title" ? (
                    <>
                      <span className="palette-thumb">
                        {r.hit.posterUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={posterSrc(r.hit.posterUrl)!} alt="" loading="lazy" />
                        ) : null}
                      </span>
                      <span className="palette-text">
                        <b>{r.hit.title}</b>
                        <small>
                          {TYPE_LABEL[r.hit.type]}
                          {r.hit.year ? ` · ${r.hit.year}` : ""}
                        </small>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="palette-icon">
                        <Icon d={r.icon} />
                      </span>
                      <span className="palette-text">
                        <b>{r.label}</b>
                        <small>{r.sub}</small>
                      </span>
                    </>
                  )}
                  <span className="palette-enter" aria-hidden="true">↵</span>
                </div>
              </li>
            );
          })}
          {term.length >= 2 && !titleCount && hitsFor === term && <li className="palette-empty">No titles match “{term}”.</li>}
        </ul>
        <div className="palette-foot" aria-hidden="true">
          <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>/</kbd> or <kbd>{mac ? "⌘K" : "Ctrl K"}</kbd> anywhere</span>
        </div>
      </div>
    </dialog>
  );
}
