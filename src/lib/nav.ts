/**
 * The departments of the app. Only departments with real screens are listed as `ready`; the
 * others are planned and are never shown in navigation until they exist.
 */
export type DeptKey = "home" | "library" | "discover" | "calendar" | "queue" | "collections" | "rankings" | "insights" | "together" | "diary" | "services" | "assistant" | "studio";

export interface Dept {
  key: DeptKey;
  label: string;
  href: string;
  ready: boolean;
  /** Short line for the command palette. */
  blurb: string;
  icon: string;
  /** Paths that belong to it (prefix match). */
  match: string[];
}

export const DEPARTMENTS: Dept[] = [
  { key: "home", label: "Home", href: "/", ready: true, blurb: "What's next, from your own history", icon: "M4 11l8-7 8 7 M6 9.5V20h12V9.5 M10 20v-6h4v6", match: ["/"] },
  { key: "library", label: "Library", href: "/watch/all", ready: true, blurb: "Everything you've logged", icon: "M4 4h4v16H4z M10 4h4v16h-4z M16.5 4.5l3.5 1-4 15-3.5-1z", match: ["/watch", "/anime", "/games", "/reading"] },
  { key: "discover", label: "Discover", href: "/recommended", ready: true, blurb: "Picks from your ratings, your Entertainment DNA", icon: "M12 3a9 9 0 100 18 9 9 0 000-18z M15.5 8.5l-2 5-5 2 2-5z", match: ["/recommended", "/discover", "/dna"] },
  { key: "calendar", label: "Calendar", href: "/calendar", ready: true, blurb: "Releases and your watchlist dates", icon: "M4 6h16v14H4z M4 10h16 M8 3v5 M16 3v5", match: ["/calendar"] },
  { key: "queue", label: "Queue", href: "/queue", ready: true, blurb: "Up next across every kind, and what to do tonight", icon: "M4 6h16 M4 12h16 M4 18h10 M18 16l3 2-3 2z", match: ["/queue"] },
  { key: "collections", label: "Collections", href: "/lists", ready: true, blurb: "Your lists, mixed across kinds", icon: "M5 5h14v4H5z M5 11h14v4H5z M5 17h9v2H5z", match: ["/lists", "/franchises", "/universe", "/collection", "/challenges"] },
  { key: "rankings", label: "Rankings", href: "/rankings", ready: true, blurb: "Rankings, characters, Rating Lab, awards, Hall of Fame and moments", icon: "M8 4h8v6a4 4 0 01-8 0z M8 6H5a3 3 0 003 4 M16 6h3a3 3 0 01-3 4 M12 14v3 M8 20h8 M9 17h6", match: ["/rankings", "/characters", "/arena", "/lore", "/lab", "/compare", "/hall", "/awards", "/moments"] },
  { key: "insights", label: "Insights", href: "/stats", ready: true, blurb: "Your viewing, in numbers and pictures", icon: "M4 20V10 M10 20V4 M16 20v-7 M22 20H2", match: ["/stats", "/wrapped"] },
  { key: "together", label: "Together", href: "/together", ready: true, blurb: "Private shared spaces and shared progress", icon: "M9 11a3 3 0 100-6 3 3 0 000 6z M17 11a3 3 0 100-6 3 3 0 000 6z M3 20a6 6 0 0112 0 M13 20a6 6 0 018 -5.3", match: ["/together"] },
  { key: "diary", label: "Diary", href: "/diary", ready: true, blurb: "By day, plus your memories and personal wiki", icon: "M6 3h11a2 2 0 012 2v16H8a2 2 0 01-2-2z M6 19a2 2 0 012-2h11 M10 7h6 M10 11h6", match: ["/diary", "/memories", "/wiki"] },
  { key: "services", label: "Services", href: "/services", ready: true, blurb: "Subscriptions, stores and where to get things", icon: "M3 7h18v12H3z M3 11h18 M7 15h3", match: ["/services"] },
  { key: "assistant", label: "Assistant", href: "/assistant", ready: true, blurb: "Ask about your library: answers from your own records", icon: "M4 5h16v11H9l-5 4z M8 9h8 M8 12h5", match: ["/assistant", "/search"] },
  { key: "studio", label: "Studio", href: "/studio", ready: true, blurb: "Add, import, back up, settings", icon: "M12 8a4 4 0 100 8 4 4 0 000-8z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2", match: ["/studio"] },
];

export const readyDepartments = () => DEPARTMENTS.filter((d) => d.ready);

export function deptForPath(path: string): DeptKey {
  if (path === "/") return "home";
  for (const d of DEPARTMENTS) if (d.ready && d.key !== "home" && d.match.some((m) => path === m || path.startsWith(m + "/"))) return d.key;
  return "home";
}
