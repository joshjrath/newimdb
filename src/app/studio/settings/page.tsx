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

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  await requireOwnerPage("/studio/settings");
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
