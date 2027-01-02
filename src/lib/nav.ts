/**
 * The app's information architecture (Sprint 05 consolidation).
 *
 * Ten departments, never one top-level item per feature. Everything else is a page INSIDE a
 * department: shown in the rail only while you're in that department, grouped in the phone
 * "More" sheet, and every page is reachable from the command palette and Search.
 *
 *   Home · Library · Discover · Calendar · Collections · Rankings · Insights · History ·
 *   Assistant · Studio (settings & management)
 *
 * Sprint 04 had Queue, Together, Diary and Services as departments of their own; they are now
 * pages of Calendar, Collections, History and Studio. No route moved, so no URL changed; the
 * short aliases in next.config.ts (e.g. /settings, /health, /insights) redirect to their pages.
 */
export type DeptKey = "home" | "library" | "discover" | "calendar" | "collections" | "rankings" | "insights" | "history" | "assistant" | "studio";

export interface Dept {
  key: DeptKey;
  label: string;
  href: string;
  ready: boolean;
  /** Short line for the command palette. */
  blurb: string;
  icon: string;
  /** Paths that belong to it (prefix match). The most specific match wins (see deptForPath). */
  match: string[];
}

export const ICONS = {
  home: "M4 11l8-7 8 7 M6 9.5V20h12V9.5 M10 20v-6h4v6",
  library: "M4 4h4v16H4z M10 4h4v16h-4z M16.5 4.5l3.5 1-4 15-3.5-1z",
  discover: "M12 3a9 9 0 100 18 9 9 0 000-18z M15.5 8.5l-2 5-5 2 2-5z",
  calendar: "M4 6h16v14H4z M4 10h16 M8 3v5 M16 3v5",
  collections: "M5 5h14v4H5z M5 11h14v4H5z M5 17h9v2H5z",
  rankings: "M8 4h8v6a4 4 0 01-8 0z M8 6H5a3 3 0 003 4 M16 6h3a3 3 0 01-3 4 M12 14v3 M8 20h8 M9 17h6",
  insights: "M4 20V10 M10 20V4 M16 20v-7 M22 20H2",
  history: "M12 7v5l3 2 M3.5 12a8.5 8.5 0 102.5-6 M3 4v4h4",
  assistant: "M4 5h16v11H9l-5 4z M8 9h8 M8 12h5",
  studio: "M12 8a4 4 0 100 8 4 4 0 000-8z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2",
  search: "M11 4a7 7 0 100 14 7 7 0 000-14z M20 20l-4-4",
  capture: "M12 5v14 M5 12h14",
} as const;

export const DEPARTMENTS: Dept[] = [
  { key: "home", label: "Home", href: "/", ready: true, blurb: "Continue, tonight, releases and your goals", icon: ICONS.home, match: ["/", "/notifications"] },
  { key: "library", label: "Library", href: "/watch/all", ready: true, blurb: "Everything you watch, play and read", icon: ICONS.library, match: ["/watch", "/anime", "/games", "/reading"] },
  { key: "discover", label: "Discover", href: "/recommended", ready: true, blurb: "Something to watch, play or read next", icon: ICONS.discover, match: ["/recommended", "/discover"] },
  { key: "calendar", label: "Calendar", href: "/calendar", ready: true, blurb: "Releases, plans, your queue and goals", icon: ICONS.calendar, match: ["/calendar", "/queue", "/challenges"] },
  { key: "collections", label: "Collections", href: "/lists", ready: true, blurb: "Lists, franchises, what you own, shared spaces", icon: ICONS.collections, match: ["/lists", "/franchises", "/universe", "/collection", "/together"] },
  { key: "rankings", label: "Rankings", href: "/rankings", ready: true, blurb: "Rankings, Arena, drafts, tournaments, Hall of Fame, awards", icon: ICONS.rankings, match: ["/rankings", "/characters", "/arena", "/lore", "/lab", "/compare", "/hall", "/awards"] },
  { key: "insights", label: "Insights", href: "/stats", ready: true, blurb: "Stats, rating intelligence, Entertainment DNA, Wrapped", icon: ICONS.insights, match: ["/stats", "/insights", "/dna", "/wrapped"] },
  { key: "history", label: "History", href: "/history", ready: true, blurb: "Time Machine, journal, diary, moments, memories, wiki", icon: ICONS.history, match: ["/history", "/journal", "/diary", "/moments", "/memories", "/wiki", "/voice"] },
  { key: "assistant", label: "Assistant", href: "/assistant", ready: true, blurb: "Ask about your library, or search everything", icon: ICONS.assistant, match: ["/assistant", "/search"] },
  { key: "studio", label: "Studio", href: "/studio", ready: true, blurb: "Add, import, connections, health, devices, backups, settings", icon: ICONS.studio, match: ["/studio", "/services", "/profile"] },
];

export const readyDepartments = () => DEPARTMENTS.filter((d) => d.ready);

const matches = (path: string, m: string) => (m === "/" ? path === "/" : path === m || path.startsWith(m + "/"));

/** The department a path belongs to: the longest matching prefix wins. */
export function deptForPath(path: string): DeptKey {
  const clean = path.split(/[?#]/)[0] || "/";
  let best: { key: DeptKey; len: number } | null = null;
  for (const d of DEPARTMENTS) {
    if (!d.ready) continue;
    for (const m of d.match) if (matches(clean, m) && (!best || m.length > best.len)) best = { key: d.key, len: m.length };
  }
  return best?.key ?? "home";
}

/**
 * Pages inside a department, shown only while you're in that department (contextual, so the rail
 * never grows a link per feature) and all searchable from the command palette.
 * `words` are extra search terms for the palette. `group` splits long lists in the rail and the
 * More sheet.
 */
export interface SubPage { label: string; href: string; blurb: string; words?: string; group?: string }
export const SUBPAGES: Record<DeptKey, SubPage[]> = {
  home: [{ label: "Notifications", href: "/notifications", blurb: "Briefing, new episodes, releases you follow", words: "alerts briefing bell" }],
  library: [
    { label: "All media", href: "/watch/all", blurb: "Every kind in one library", words: "everything library all" },
    { label: "Anime HQ", href: "/anime", blurb: "Watching, airing, seasons, arcs and manga progress", words: "anime seasons cours arcs filler" },
    { label: "Seasonal anime", href: "/anime/season", blurb: "Browse by year, season, studio and format", words: "season winter spring summer fall" },
    { label: "Games HQ", href: "/games", blurb: "Playthroughs, sessions, quests, achievements, endings", words: "games playing sessions achievements" },
    { label: "Reading HQ", href: "/reading", blurb: "Books, audiobooks, manga, comics, webtoons", words: "books manga comics chapters pages reading" },
  ],
  discover: [
    { label: "For you", href: "/recommended", blurb: "Picks from your ratings and taste", words: "recommendations picks suggestions what to watch" },
    { label: "Anime catalogue", href: "/discover/anime", blurb: "Browse the anime catalogue", words: "anime browse catalogue anilist" },
    { label: "Catalogue", href: "/discover/catalog", blurb: "Films, shows, games and books to add", words: "catalogue browse tmdb find new" },
  ],
  calendar: [
    { label: "Calendar", href: "/calendar", blurb: "Releases, your plans and what you did", words: "releases schedule plans week month ics" },
    { label: "Queue", href: "/queue", blurb: "Up next across every kind, and what to do tonight", words: "queue up next tonight backlog planner" },
    { label: "Challenges & goals", href: "/challenges", blurb: "Optional personal challenges and goals", words: "goals challenges targets planner" },
  ],
  collections: [
    { label: "Lists", href: "/lists", blurb: "Your lists, mixed across kinds", words: "lists collections" },
    { label: "Franchises & universes", href: "/franchises", blurb: "Universe Explorer: orders, relations, timelines", words: "franchise universe explorer order timeline" },
    { label: "Collection Room", href: "/collection", blurb: "What you own: editions, shelves, wishlist", words: "owned editions physical shelf wishlist" },
    { label: "Together", href: "/together", blurb: "Private shared spaces and shared progress", words: "shared watchlist together friends partner" },
  ],
  rankings: [
    { label: "Rankings", href: "/rankings", blurb: "Your ranked boards", words: "ranked boards tiers top", group: "Rank" },
    { label: "Arena", href: "/arena", blurb: "Head-to-head picks", words: "versus head to head", group: "Play" },
    { label: "Drafts", href: "/arena/drafts", blurb: "Fantasy drafts of characters, titles and franchises", words: "draft fantasy picks rounds snake", group: "Play" },
    { label: "Tournaments", href: "/arena/tournaments", blurb: "Brackets and groups; results never change your ratings", words: "tournament bracket knockout groups", group: "Play" },
    { label: "Matchups", href: "/arena/matchups", blurb: "Character versus character, with the reasoning", words: "matchup versus who would win battle", group: "Play" },
    { label: "Hall of Fame", href: "/hall", blurb: "Your hand-picked all-time favourites", words: "favourites hall fame all time", group: "Honour" },
    { label: "Awards", href: "/awards", blurb: "Annual and custom awards, nominees and winners", words: "awards ceremony nominees winners", group: "Honour" },
    { label: "Characters", href: "/characters", blurb: "Characters, criteria and leaderboards", words: "characters cast favourites", group: "Rate" },
    { label: "Factions & lore", href: "/lore", blurb: "Factions, organisations, locations, powers", words: "lore factions locations powers", group: "Rate" },
    { label: "Rating Lab", href: "/lab", blurb: "Criteria, templates, arc/episode/character ratings", words: "criteria templates rating lab", group: "Rate" },
    { label: "Compare", href: "/compare", blurb: "Side-by-side comparisons of anything you've rated", words: "compare side by side versus", group: "Rate" },
  ],
  insights: [
    { label: "Stats", href: "/stats", blurb: "Your viewing, in numbers and pictures", words: "stats numbers charts hours" },
    { label: "Rating intelligence", href: "/insights/ratings", blurb: "How you rate, against audiences and over time", words: "ratings audience imdb compare tendencies" },
    { label: "Entertainment DNA", href: "/dna", blurb: "Your taste, explained", words: "taste dna profile genres" },
    { label: "Wrapped", href: "/wrapped", blurb: "Your year, in review", words: "year review wrapped recap" },
    { label: "Anime insights", href: "/anime/insights", blurb: "Studios, seasons, episodes and arcs", words: "anime stats studios" },
  ],
  history: [
    { label: "Time Machine", href: "/history", blurb: "How your ratings, favourites and rankings changed", words: "time machine history past changes timeline", group: "Time" },
    { label: "Compare periods", href: "/history/compare", blurb: "You then and you now", words: "then now compare years", group: "Time" },
    { label: "Diary", href: "/diary", blurb: "Everything you logged, day by day", words: "diary log days watched", group: "Time" },
    { label: "Journal", href: "/journal", blurb: "Your reflections, private unless you share an excerpt", words: "journal reflections writing diary entries", group: "Write" },
    { label: "Moments", href: "/moments", blurb: "Scenes, fights, twists and quotes you loved", words: "moments scenes quotes fights", group: "Write" },
    { label: "Voice notes", href: "/voice", blurb: "Say what you watched, read or played; approve the updates", words: "voice microphone record speak dictate transcript recap", group: "Write" },
    { label: "Memory Vault", href: "/memories", blurb: "Memories, first experiences, events", words: "memories first time events", group: "Write" },
    { label: "Personal wiki", href: "/wiki", blurb: "Notes, lore, theories, research", words: "wiki notes theories research", group: "Write" },
  ],
  assistant: [
    { label: "Assistant", href: "/assistant", blurb: "Answers from your own records", words: "ask question chat" },
    { label: "Search everything", href: "/search", blurb: "Titles, characters, episodes, journal, moments, wiki…", words: "search find everything" },
  ],
  studio: [
    { label: "Manage titles", href: "/studio", blurb: "Edit, merge and organise titles", words: "manage edit titles", group: "Library" },
    { label: "Add a title", href: "/studio/new", blurb: "Movie, show, anime, game, book, manga or comic", words: "add new create", group: "Library" },
    { label: "Library health", href: "/studio/health", blurb: "Duplicates, gaps and checks to review", words: "health duplicates merge conflicts data quality", group: "Library" },
    { label: "Metadata review", href: "/studio/review", blurb: "Missing artwork and gaps: approve each change", words: "metadata artwork review", group: "Library" },
    { label: "Rating Studio", href: "/studio/ratings", blurb: "Rate in bulk", words: "rate ratings bulk", group: "Library" },
    { label: "Recently deleted", href: "/studio/recently-deleted", blurb: "Restore what you deleted in the last 14 days", words: "trash undo restore deleted", group: "Library" },
    { label: "Import & backup", href: "/studio/import", blurb: "Letterboxd, IMDb, JSON and full backups", words: "import export backup restore letterboxd imdb", group: "Data" },
    { label: "Backups", href: "/studio/backups", blurb: "Automatic verified backups, restore tests, off-site copies", words: "backup backups restore disaster recovery offsite snapshot", group: "Data" },
    { label: "Imports", href: "/studio/imports", blurb: "Steam, AniList, MyAnimeList, Goodreads… dry run first", words: "steam anilist myanimelist goodreads import", group: "Data" },
    { label: "Connected apps", href: "/studio/connections", blurb: "Ash Ecosystem connections and permissions", words: "bridge connections ash permissions apps", group: "Data" },
    { label: "Devices & sync", href: "/studio/devices", blurb: "Install, offline captures, conflicts, passkeys", words: "devices offline sync conflicts passkeys install iphone", group: "Data" },
    { label: "Services", href: "/services", blurb: "Subscriptions, stores and where to get things", words: "services subscriptions streaming stores", group: "Data" },
    { label: "Profile", href: "/profile", blurb: "Your Entertainment Profile and what you share", words: "profile public share", group: "You" },
    { label: "Settings", href: "/studio/settings", blurb: "Spoilers, appearance, password, jobs", words: "settings preferences spoilers password", group: "You" },
  ],
};

export interface Place { key: DeptKey; label: string; href: string; blurb: string; icon: string; words: string; dept: string }

/** Every place the command palette can jump to (departments first, then their pages). */
export function allPlaces(): Place[] {
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const d of readyDepartments()) {
    const add = (p: Place) => !seen.has(p.href) && (seen.add(p.href), out.push(p));
    add({ key: d.key, label: d.label, href: d.href, blurb: d.blurb, icon: d.icon, words: `${d.label} ${d.blurb}`.toLowerCase(), dept: d.label });
    for (const s of SUBPAGES[d.key]) add({ key: d.key, label: s.label, href: s.href, blurb: s.blurb, icon: d.icon, words: `${s.label} ${s.blurb} ${s.words ?? ""} ${d.label}`.toLowerCase(), dept: d.label });
  }
  return out;
}

/** Is `href` the current page (exact, or a page beneath it that no more specific sibling claims)? */
export function subPageActive(path: string, href: string, siblings: string[] = []) {
  const clean = path.split(/[?#]/)[0];
  if (clean === href) return true;
  if (href === "/" || !clean.startsWith(href + "/")) return false;
  return !siblings.some((s) => s !== href && s.length > href.length && (clean === s || clean.startsWith(s + "/")));
}

/** Groups of the phone tab bar's More sheet (and the order they appear in). */
export const MORE_GROUPS: DeptKey[] = ["library", "discover", "calendar", "collections", "rankings", "insights", "history", "assistant", "studio"];
