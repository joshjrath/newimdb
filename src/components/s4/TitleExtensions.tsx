import type { MediaType } from "@/lib/domain/types";
import { AnimeTitlePanel } from "./anime/AnimeTitlePanel";
import { DepthTitlePanels } from "./depth/DepthTitlePanels";
import { TrackTitlePanels } from "./track/TrackTitlePanels";
import { MemoryTitlePanels } from "./memory/MemoryTitlePanels";
import { TitleSpoilerNote } from "../s5/ux/TitleSpoilerNote";
import { JournalFor } from "../s5/journal/JournalFor";

/**
 * Sprint 04 sections on a title page (server component). Each area owns its own panel file;
 * panels must apply the server-side spoiler guard before sending anything to the browser.
 */
export async function TitleExtensions({ mediaId, type }: { mediaId: number; type: MediaType }) {
  return (
    <>
      {/* Sprint 05 (ux): why things are hidden here, and "I finished this" for completed titles with gaps */}
      <TitleSpoilerNote mediaId={mediaId} />
      {/* Anime & franchise area: structure (sagas/arcs/orders), adaptation mapping, themes, credits */}
      <AnimeTitlePanel mediaId={mediaId} type={type} />
      {/* Depth area: characters, factions/lore, Rating Lab, comparisons, hall of fame */}
      <DepthTitlePanels mediaId={mediaId} type={type} />
      {/* Tracking area: games (quests, bosses, endings), reading detail, collection/ownership */}
      <TrackTitlePanels mediaId={mediaId} type={type} />
      {/* Memory area: moments, wiki notes, memories */}
      <MemoryTitlePanels mediaId={mediaId} type={type} />
      {/* Sprint 05 journal area: your journal entries about this title */}
      <JournalFor subject="media" id={mediaId} name="this title" />
    </>
  );
}
