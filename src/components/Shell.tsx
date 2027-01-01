import Link from "next/link";
import { Suspense } from "react";
import { countMedia } from "@/lib/repo/media";
import { CATEGORY_LABEL, CATEGORY_TO_TYPE, type Category } from "@/lib/domain/types";
import { readyDepartments, allPlaces, SUBPAGES, type DeptKey } from "@/lib/nav";
import { QuickCapture } from "./s4/capture/QuickCapture";
import { AppSwitcher } from "./s4/bridge/AppSwitcher";
import { DeviceMount } from "./s4/device/DeviceMount";
import { MenuButton, SignOutButton } from "./ShellClient";
import { UpdateBell } from "./UpdateBell";
import { TouchDrag } from "./TouchDrag";
import { CommandPalette, SearchTrigger } from "./ui/CommandPalette";
import { updatesSummary } from "@/lib/repo/releases";
import { Icon } from "./ui/Icon";
import { NotificationBell } from "./intel/notify/NotificationBell";

export type ShellActive = Category | "all" | "home" | "studio" | "new" | "import" | "settings" | "stats" | "recommended" | "discover" | "lists" | "rankings" | "calendar" | "health" | "queue" | "together" | "diary" | "services" | "ratings" | "assistant" | "dna" | "arena" | "wrapped" | "notifications"
  // Sprint 04
  | "anime-hq" | "collection" | "challenges" | "characters" | "lore" | "lab" | "compare" | "hall" | "awards" | "moments" | "memories" | "wiki" | "search" | "imports" | "connections" | "review" | "recently-deleted" | "devices";

const CATEGORIES = Object.keys(CATEGORY_TO_TYPE) as Category[];
const STUDIO: { key: ShellActive; href: string; label: string }[] = [
  { key: "studio", href: "/studio", label: "Manage titles" },
  { key: "new", href: "/studio/new", label: "Add a title" },
  { key: "import", href: "/studio/import", label: "Import & backup" },
  { key: "health", href: "/studio/health", label: "Data health" },
  { key: "ratings", href: "/studio/ratings", label: "Rating Studio" },
  { key: "settings", href: "/studio/settings", label: "Settings" },
];

/** Which department a page belongs to. */
function deptOf(active?: ShellActive): DeptKey {
  switch (active) {
    case "home": return "home";
    case "movies": case "tv": case "anime": case "games": case "books": case "manga": case "comics": case "all": return "library";
    case "queue": return "queue";
    case "together": return "together";
    case "diary": return "diary";
    case "services": return "services";
    case "recommended": case "discover": case "dna": return "discover";
    case "assistant": return "assistant";
    case "arena": case "characters": case "lore": case "lab": case "compare": case "hall": case "awards": case "moments": return "rankings";
    case "anime-hq": return "library";
    case "collection": case "challenges": return "collections";
    case "memories": case "wiki": return "diary";
    case "search": return "assistant";
    case "wrapped": return "insights";
    case "notifications": return "home";
    case "calendar": return "calendar";
    case "lists": return "collections";
    case "rankings": return "rankings";
    case "stats": return "insights";
    case undefined: return "home";
    default: return "studio";
  }
}

/**
 * The app shell: a department rail on the left (desktop), a slim top bar with global search and
 * quick add, and a bottom bar on phones. `category` sets the fallback accent for library pages.
 */
export function Shell({ children, active, category }: { children: React.ReactNode; active?: ShellActive; category?: Category }) {
  const counts = countMedia();
  const updates = updatesSummary();
  const cat = category ?? (CATEGORIES.includes(active as Category) ? (active as Category) : undefined);
  const dept = deptOf(active);
  const depts = readyDepartments();
  const here = (k: DeptKey) => (dept === k ? "page" : undefined);
  return (
    <div className={`shell${cat ? ` cat-${cat}` : ""}`} data-dept={dept}>
      <aside className="rail" aria-label="Departments">
        <div className="inner">
          <div className="rail-top">
            <Link className="mark" href="/">
              <span className="mark-glyph" aria-hidden="true" />
              Specular
            </Link>
            <Suspense fallback={null}>
              <MenuButton />
            </Suspense>
          </div>
          <div className="rail-rest">
            <nav className="dept-nav" aria-label="Main">
              {depts
                .filter((d) => d.key !== "studio")
                .map((d) => (
                  <div key={d.key} className="dept-group">
                    <Link className={`dept dept-${d.key}`} href={d.href} aria-current={here(d.key)}>
                      <Icon d={d.icon} />
                      <span>{d.label}</span>
                      {d.key === "library" && <span className="n">{counts.total}</span>}
                    </Link>
                    {d.key !== "library" && dept === d.key && SUBPAGES[d.key] && (
                      <div className="dept-sub dept-sub-pages" role="group" aria-label={`${d.label} pages`}>
                        {SUBPAGES[d.key]!.map((p) => (
                          <Link key={p.href} href={p.href} aria-current={active && p.href.endsWith(`/${active}`) ? "page" : undefined}>
                            {p.label}
                          </Link>
                        ))}
                      </div>
                    )}
                    {d.key === "library" && dept === "library" && (
                      <div className="dept-sub dept-sub-pages" role="group" aria-label="Library departments">
                        {SUBPAGES.library!.map((p) => (
                          <Link key={p.href} href={p.href} aria-current={active === "anime-hq" && p.href === "/anime" ? "page" : undefined}>
                            {p.label}
                          </Link>
                        ))}
                      </div>
                    )}
                    {d.key === "library" && (
                      <div className="dept-sub" role="group" aria-label="Library by kind">
                        {CATEGORIES.map((c) => (
                          <Link key={c} className={`cat-${c}`} href={`/watch/${c}`} aria-current={active === c ? "page" : undefined}>
                            <span className="dot" aria-hidden="true" />
                            {CATEGORY_LABEL[c]}
                            <span className="n">{counts[CATEGORY_TO_TYPE[c]]}</span>
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
            </nav>
            <h3 id="studio-h">Studio</h3>
            <nav className="studio" aria-labelledby="studio-h">
              {STUDIO.map((s) => (
                <Link key={s.key} href={s.href} aria-current={active === s.key ? "page" : undefined}>
                  {s.label}
                </Link>
              ))}
              {SUBPAGES.studio!.map((s) => (
                <Link key={s.href} href={s.href} aria-current={active && s.href === `/studio/${active}` ? "page" : undefined}>
                  {s.label}
                </Link>
              ))}
            </nav>
            <div className="live">
              <span className="pulse" aria-hidden="true" />
              Private · only you
              <SignOutButton />
            </div>
          </div>
        </div>
      </aside>

      <nav className="tabbar" aria-label="Quick">
        <Link href="/" aria-current={here("home")}>
          <Icon d={depts[0].icon} size={22} />
          Home
        </Link>
        <Link href="/watch/all" aria-current={here("library")}>
          <Icon d={depts.find((d) => d.key === "library")!.icon} size={22} />
          Library
        </Link>
        <SearchTrigger variant="tab" />
        <Link href="/recommended" aria-current={here("discover")}>
          <Icon d={depts.find((d) => d.key === "discover")!.icon} size={22} />
          Discover
        </Link>
        <Suspense fallback={null}>
          <MenuButton variant="tab" />
        </Suspense>
      </nav>

      <TouchDrag />
      <main id="main">
        <div className="topline">
          <SearchTrigger variant="bar" />
          <Link className="btn quick-add" href="/studio/new">
            <Icon d="M12 5v14 M5 12h14" size={16} />
            <span>Add</span>
          </Link>
          <QuickCapture />
          <AppSwitcher />
          <NotificationBell />
          <UpdateBell initial={updates} />
        </div>
        {updates.storage.warning && (
          <div className="storage-warning" role="alert">
            <b>Your data isn&apos;t safe yet.</b> {updates.storage.warning}
          </div>
        )}
        {children}
      </main>
      <CommandPalette departments={allPlaces()} />
      <DeviceMount />
    </div>
  );
}
