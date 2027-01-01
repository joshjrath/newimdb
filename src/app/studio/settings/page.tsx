import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { PeopleSettings } from "@/components/studio/PeopleSettings";
import { EpisodeSyncSettings } from "@/components/studio/EpisodeSyncSettings";
import { AnimeCheckSettings } from "@/components/studio/AnimeCheckSettings";
import { listPeople } from "@/lib/repo/people";
import { GenreSettings } from "@/components/studio/GenreSettings";
import { genreState } from "@/lib/genres/state";
import { getSettings, listSavedFilters } from "@/lib/repo/eco/prefs";
import { catalogStatus } from "@/lib/providers/catalog";
import { DisplaySettings } from "@/components/eco/social/DisplaySettings";
import { AssistantSettings } from "@/components/intel/assistant/AssistantSettings";
import { NotificationSettings } from "@/components/intel/notify/NotificationSettings";
import { SpoilerPrefsPanel } from "@/components/s5/ux/SpoilerPrefs";
import { getSpoilerPrefs } from "@/lib/spoiler/prefs";
import { getDb } from "@/lib/db";
import { mediaHref } from "@/lib/domain/links";
import type { MediaType } from "@/lib/domain/types";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  await requireOwnerPage("/studio/settings");
  const spoiler = getSpoilerPrefs();
  const finished = spoiler.finishedTitles.length
    ? (getDb().prepare(`SELECT id, title, type FROM media WHERE id IN (SELECT value FROM json_each(?)) ORDER BY title COLLATE NOCASE`).all(JSON.stringify(spoiler.finishedTitles)) as { id: number; title: string; type: MediaType }[]).map((m) => ({ id: m.id, title: m.title, href: mediaHref(m) }))
    : [];
  return (
    <Shell active="settings">
      <header className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="sub">Private to you.</p>
        </div>
      </header>
      <div className="stack">
        <DisplaySettings initial={getSettings()} filters={listSavedFilters()} catalog={catalogStatus()} fixtures={process.env.CATALOG_FIXTURES === "1"} />
        <SpoilerPrefsPanel initial={spoiler} titles={finished} />
        <NotificationSettings />
        <AssistantSettings />
        <PeopleSettings initial={listPeople()} />
        <GenreSettings initial={genreState()} />
        <EpisodeSyncSettings />
        <AnimeCheckSettings />
      </div>
    </Shell>
  );
}
