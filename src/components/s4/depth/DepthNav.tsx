import Link from "next/link";

export type DepthTab = "characters" | "leaderboards" | "lore" | "lab" | "compare" | "hall" | "awards" | "arena";
const TABS: { key: DepthTab; href: string; label: string }[] = [
  { key: "characters", href: "/characters", label: "Characters" },
  { key: "leaderboards", href: "/characters?view=boards", label: "Leaderboards" },
  { key: "lore", href: "/lore", label: "Factions & places" },
  { key: "lab", href: "/lab", label: "Rating Lab" },
  { key: "compare", href: "/compare", label: "Compare" },
  { key: "hall", href: "/hall", label: "Hall of Fame" },
  { key: "awards", href: "/awards", label: "Awards" },
  { key: "arena", href: "/arena", label: "Arena" },
];

/** One contextual strip for the opinion tools grouped under Rankings (no extra nav items). */
export function DepthNav({ at }: { at: DepthTab }) {
  return (
    <nav className="seg dp-nav" aria-label="Rankings tools">
      <Link href="/rankings">Rankings</Link>
      {TABS.map((t) => (
        <Link key={t.key} href={t.href} aria-current={at === t.key ? "page" : undefined}>{t.label}</Link>
      ))}
    </nav>
  );
}
