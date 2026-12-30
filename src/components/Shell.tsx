import Link from "next/link";
import { countMedia } from "@/lib/repo/media";
import { CATEGORY_LABEL, CATEGORY_TO_TYPE, type Category } from "@/lib/domain/types";
import { Suspense } from "react";
import { MenuButton, SignOutButton } from "./ShellClient";
import { UpdateBell } from "./UpdateBell";
import { TouchDrag } from "./TouchDrag";
import { RailSearch } from "./RailSearch";
import { updatesSummary } from "@/lib/repo/releases";

export type ShellActive = Category | "all" | "studio" | "new" | "import" | "settings" | "stats" | "recommended" | "lists" | "rankings" | "calendar";

const CATEGORIES = Object.keys(CATEGORY_TO_TYPE) as Category[];
const STUDIO: { key: ShellActive; href: string; label: string }[] = [
  { key: "studio", href: "/studio", label: "Manage" },
  { key: "new", href: "/studio/new", label: "Add title" },
  { key: "import", href: "/studio/import", label: "Import & backup" },
  { key: "settings", href: "/studio/settings", label: "Settings" },
];

/** Specular's shell: a rounded rail on the left, the page on the right. `category` sets the block colour. */
export function Shell({ children, active, category }: { children: React.ReactNode; active?: ShellActive; category?: Category }) {
  const counts = countMedia();
  const updates = updatesSummary();
  const cat = category ?? (CATEGORIES.includes(active as Category) ? (active as Category) : undefined);
  return (
    <div className={`shell${cat ? ` cat-${cat}` : ""}`}>
      <aside className="rail">
        <div className="inner">
          <div className="rail-top">
            <Link className="mark" href="/watch/movies">
              Specular<small>Watch</small>
            </Link>
            <Suspense fallback={null}>
              <MenuButton />
            </Suspense>
          </div>
          <div className="rail-rest">
          <RailSearch />
          <Link className="rail-feature" href="/recommended" aria-current={active === "recommended" ? "page" : undefined}>
            <span className="rail-feature-icon" aria-hidden="true">✦</span>
            <span>Recommended<small>Picked for you</small></span>
          </Link>
          <nav aria-label="Library">
            {CATEGORIES.map((c) => (
              <Link key={c} className={`cat-${c}`} href={`/watch/${c}`} aria-current={active === c ? "page" : undefined}>
                <span className="dot" />
                {CATEGORY_LABEL[c]}
                <span className="n">{counts[CATEGORY_TO_TYPE[c]]}</span>
              </Link>
            ))}
            <Link className="cat-all" href="/watch/all" aria-current={active === "all" ? "page" : undefined}>
              <span className="dot" />
              All Media
              <span className="n">{counts.total}</span>
            </Link>
          </nav>
          <nav className="more-nav" aria-label="More">
            <Link className="more-lists" href="/lists" aria-current={active === "lists" ? "page" : undefined}><span className="shape" aria-hidden="true" />Lists</Link>
            <Link className="more-stats" href="/stats" aria-current={active === "stats" ? "page" : undefined}><span className="shape" aria-hidden="true" />Statistics</Link>
            <Link className="more-rankings" href="/rankings" aria-current={active === "rankings" ? "page" : undefined}><span className="shape" aria-hidden="true" />Rankings</Link>
            <Link className="more-calendar" href="/calendar" aria-current={active === "calendar" ? "page" : undefined}><span className="shape" aria-hidden="true" />Release calendar</Link>
          </nav>
          <h3>Studio</h3>
          <nav className="studio" aria-label="Studio">
            {STUDIO.map((s) => (
              <Link key={s.key} href={s.href} aria-current={active === s.key ? "page" : undefined}>
                {s.label}
              </Link>
            ))}
          </nav>
          <div className="live">
            <span className="pulse" />
            Private · only you
            <SignOutButton />
          </div>
          </div>
        </div>
      </aside>
      <nav className="tabbar" aria-label="Quick">
        {CATEGORIES.map((c) => (
          <Link key={c} className={`cat-${c}`} href={`/watch/${c}`} aria-current={active === c ? "page" : undefined}>
            <TabIcon name={c} />
            {c === "tv" ? "TV" : CATEGORY_LABEL[c]}
          </Link>
        ))}
        <Link className="tab-rec" href="/recommended" aria-current={active === "recommended" ? "page" : undefined}>
          <TabIcon name="rec" />For you
        </Link>
        <Link className="tab-rank" href="/rankings" aria-current={active === "rankings" ? "page" : undefined}>
          <TabIcon name="rank" />Rankings
        </Link>
      </nav>
      <TouchDrag />
      <main id="main">
        <div className="topline">
          <UpdateBell initial={updates} />
        </div>
        {updates.storage.warning && (
          <div className="storage-warning" role="alert">
            <b>Your data isn&apos;t safe yet.</b> {updates.storage.warning}
          </div>
        )}
        {children}
      </main>
    </div>
  );
}

const ICONS: Record<string, string> = {
  movies: "M4 5h16v14H4z M4 9h16 M4 15h16 M8 5v4 M16 5v4 M8 15v4 M16 15v4",
  tv: "M3 7h18v12H3z M8 3l4 4 4-4",
  anime: "M12 3l2.2 5.6L20 9.3l-4.4 3.9L17 19l-5-3-5 3 1.4-5.8L4 9.3l5.8-.7z",
  rec: "M12 3v4 M12 17v4 M3 12h4 M17 12h4 M6 6l2.5 2.5 M15.5 15.5L18 18 M18 6l-2.5 2.5 M8.5 15.5L6 18",
  rank: "M8 4h8v6a4 4 0 01-8 0z M8 6H5a3 3 0 003 4 M16 6h3a3 3 0 01-3 4 M12 14v3 M8 20h8 M9 17h6",
};

function TabIcon({ name }: { name: string }) {
  return (
    <svg className="tab-ico" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}
