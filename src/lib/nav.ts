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
  { key: "library", label: "Library", href: "/watch/all", ready: true, blurb: "Everything you've logged", icon: "M4 4h4v16H4z M10 4h4v16h-4z M16.5 4.5l3.5 1-4 15-3.5-1z", match: ["/watch"] },
  { key: "discover", label: "Discover", href: "/recommended", ready: true, blurb: "Picks from your ratings, anime directory", icon: "M12 3a9 9 0 100 18 9 9 0 000-18z M15.5 8.5l-2 5-5 2 2-5z", match: ["/recommended", "/discover"] },
  { key: "calendar", label: "Calendar", href: "/calendar", ready: true, blurb: "Releases and your watchlist dates", icon: "M4 6h16v14H4z M4 10h16 M8 3v5 M16 3v5", match: ["/calendar"] },
  { key: "queue", label: "Queue", href: "/queue", ready: false, blurb: "", icon: "", match: [] },
  { key: "collections", label: "Collections", href: "/lists", ready: true, blurb: "Your lists, mixed across kinds", icon: "M5 5h14v4H5z M5 11h14v4H5z M5 17h9v2H5z", match: ["/lists"] },
  { key: "rankings", label: "Rankings", href: "/rankings", ready: true, blurb: "Top lists, tiers and boards", icon: "M8 4h8v6a4 4 0 01-8 0z M8 6H5a3 3 0 003 4 M16 6h3a3 3 0 01-3 4 M12 14v3 M8 20h8 M9 17h6", match: ["/rankings"] },
  { key: "insights", label: "Insights", href: "/stats", ready: true, blurb: "Your viewing, in numbers and pictures", icon: "M4 20V10 M10 20V4 M16 20v-7 M22 20H2", match: ["/stats"] },
  { key: "together", label: "Together", href: "/together", ready: false, blurb: "", icon: "", match: [] },
  { key: "diary", label: "Diary", href: "/diary", ready: false, blurb: "", icon: "", match: [] },
  { key: "services", label: "Services", href: "/services", ready: false, blurb: "", icon: "", match: [] },
  { key: "assistant", label: "Assistant", href: "/assistant", ready: false, blurb: "", icon: "", match: [] },
  { key: "studio", label: "Studio", href: "/studio", ready: true, blurb: "Add, import, back up, settings", icon: "M12 8a4 4 0 100 8 4 4 0 000-8z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2", match: ["/studio"] },
];

export const readyDepartments = () => DEPARTMENTS.filter((d) => d.ready);

export function deptForPath(path: string): DeptKey {
  if (path === "/") return "home";
  for (const d of DEPARTMENTS) if (d.ready && d.key !== "home" && d.match.some((m) => path === m || path.startsWith(m + "/"))) return d.key;
  return "home";
}
