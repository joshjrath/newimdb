import Link from "next/link";
import { countMedia } from "@/lib/repo/media";
import { CATEGORY_LABEL, CATEGORY_TO_TYPE, type Category } from "@/lib/domain/types";
import { readyDepartments, allPlaces, SUBPAGES, type DeptKey } from "@/lib/nav";
import { QuickCapture } from "./s4/capture/QuickCapture";
import { AppSwitcher } from "./s4/bridge/AppSwitcher";
import { DeviceMount } from "./s4/device/DeviceMount";
import { RailNav, ShellEffects, SignOutButton, TabBar, type NavDept, type NavKind } from "./ShellClient";
import { UpdateBell } from "./UpdateBell";
import { TouchDrag } from "./TouchDrag";
import { CommandPalette, SearchTrigger } from "./ui/CommandPalette";
import { updatesSummary } from "@/lib/repo/releases";
import { Icon } from "./ui/Icon";
import { NotificationBell } from "./intel/notify/NotificationBell";
import { VoiceButton } from "./voice/VoiceRecorder";

/**
 * Which page is showing. The rail and tab bar work out the current department from the URL
 * (src/lib/nav.ts); `active` only sets the category accent and is a fallback for paths outside
 * every department. Any string is accepted so new pages don't need a change here.
 */
export type ShellActive = Category | "all" | "home" | "studio" | "new" | "import" | "settings" | "stats" | "recommended" | "discover" | "lists" | "rankings" | "calendar" | "health" | "queue" | "together" | "diary" | "services" | "ratings" | "assistant" | "dna" | "arena" | "wrapped" | "notifications"
  // Sprint 04
  | "anime-hq" | "collection" | "challenges" | "characters" | "lore" | "lab" | "compare" | "hall" | "awards" | "moments" | "memories" | "wiki" | "search" | "imports" | "connections" | "review" | "recently-deleted" | "devices"
  // Sprint 05
  | "history" | "journal" | "profile" | "insights" | "drafts" | "tournaments" | "matchups"
  | (string & {});

const CATEGORIES = Object.keys(CATEGORY_TO_TYPE) as Category[];

/** Fallback department for a page key (the URL decides first; see RailNav). */
function deptOf(active?: string): DeptKey {
  switch (active) {
    case undefined: case "home": case "notifications": return "home";
    case "movies": case "tv": case "anime": case "games": case "books": case "manga": case "comics": case "all": case "anime-hq": return "library";
    case "recommended": case "discover": return "discover";
    case "calendar": case "queue": case "challenges": return "calendar";
    case "lists": case "collection": case "together": case "franchises": case "universe": return "collections";
    case "rankings": case "arena": case "characters": case "lore": case "lab": case "compare": case "hall": case "awards": case "drafts": case "tournaments": case "matchups": return "rankings";
    case "stats": case "dna": case "wrapped": case "insights": return "insights";
    case "history": case "journal": case "diary": case "moments": case "memories": case "wiki": return "history";
    case "assistant": case "search": return "assistant";
    default: return "studio";
  }
}

/**
 * The app shell: a department rail on the left (desktop and iPad landscape), a slim top bar with
 * global search and quick add, and a five-item tab bar with a grouped "More" sheet on phones.
 * `category` sets the fallback accent for library pages.
 */
export function Shell({ children, active, category }: { children: React.ReactNode; active?: ShellActive; category?: Category }) {
  const counts = countMedia();
  const updates = updatesSummary();
  const cat = category ?? (CATEGORIES.includes(active as Category) ? (active as Category) : undefined);
  const dept = deptOf(active);
  const depts: NavDept[] = readyDepartments().map((d) => ({ key: d.key, label: d.label, href: d.href, icon: d.icon, pages: SUBPAGES[d.key].map((p) => ({ label: p.label, href: p.href, group: p.group })) }));
  const kinds: NavKind[] = CATEGORIES.map((c) => ({ key: c, label: CATEGORY_LABEL[c], href: `/watch/${c}`, n: counts[CATEGORY_TO_TYPE[c]] }));
  return (
    <div className={`shell${cat ? ` cat-${cat}` : ""}`} data-dept={dept}>
      <aside className="rail" aria-label="Departments">
        <div className="inner">
          <div className="rail-top">
            <Link className="mark" href="/">
              <span className="mark-glyph" aria-hidden="true" />
              Specular
            </Link>
          </div>
          <div className="rail-rest">
            <RailNav depts={depts} kinds={kinds} total={counts.total} fallback={dept} />
            <div className="live">
              <span className="pulse" aria-hidden="true" />
              Private · only you
              <SignOutButton />
            </div>
          </div>
        </div>
      </aside>

      <TabBar depts={depts} kinds={kinds} />

      <TouchDrag />
      <main id="main">
        <div className="topline">
          <SearchTrigger variant="bar" />
          <Link className="btn quick-add" href="/studio/new">
            <Icon d="M12 5v14 M5 12h14" size={16} />
            <span>Add</span>
          </Link>
          <VoiceButton />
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
      <ShellEffects />
    </div>
  );
}
