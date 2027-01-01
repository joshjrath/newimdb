import Link from "next/link";

/** Tabs across the anime area (HQ · Seasonal · Insights). */
export function AnimeNav({ current }: { current: "hq" | "season" | "insights" }) {
  const tabs = [
    { k: "hq", href: "/anime", label: "Anime HQ" },
    { k: "season", href: "/anime/season", label: "Seasonal" },
    { k: "insights", href: "/anime/insights", label: "Insights" },
  ] as const;
  return (
    <nav className="seg an-nav" aria-label="Anime">
      {tabs.map((t) => (
        <Link key={t.k} href={t.href} aria-current={current === t.k ? "page" : undefined}>{t.label}</Link>
      ))}
      <Link href="/watch/anime">Library</Link>
    </nav>
  );
}
