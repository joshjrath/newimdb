import { titleSpoilerStatus } from "@/lib/spoiler/titleStatus";
import { TreatFinishedButton } from "./TreatFinishedButton";

/**
 * Title page: how the Spoiler Shield reads this title, shown only when it matters — a completed
 * title whose episode/chapter marks have gaps (offer "I finished this"), one already treated as
 * finished, or progress carried across from an adaptation. Server component; reveals nothing.
 */
export function TitleSpoilerNote({ mediaId }: { mediaId: number }) {
  let st: ReturnType<typeof titleSpoilerStatus>;
  try {
    st = titleSpoilerStatus(mediaId);
  } catch {
    return null;
  }
  if (!st.shield || (!st.canTreatAsFinished && !st.viaAdaptation)) return null;
  return (
    <section className="panel ux-spoiler-note" aria-labelledby={`spn-${mediaId}`}>
      <div>
        <h2 id={`spn-${mediaId}`} className="panel-title">Spoilers on this title</h2>
        <p>{st.explanation}</p>
        {st.canTreatAsFinished && !st.treatedAsFinished && (
          <p className="hint">Finished it but didn&apos;t tick every episode? You can tell the Spoiler Shield to treat every released part as seen. Your episode history stays exactly as it is.</p>
        )}
      </div>
      {st.canTreatAsFinished && <TreatFinishedButton mediaId={mediaId} on={st.treatedAsFinished} />}
    </section>
  );
}
