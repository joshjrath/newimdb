"use client";
import { useState } from "react";
import type { MomentView } from "@/lib/s4/memory/moments";
import { MomentCard } from "./MomentsView";
import { MomentComposer } from "./MomentComposer";

export function TitleMoments({ mediaId, mediaTitle, initial, withheld }: { mediaId: number; mediaTitle: string; initial: MomentView[]; withheld: number }) {
  const [items, setItems] = useState(initial);
  return (
    <>
      <MomentComposer compact mediaId={mediaId} mediaTitle={mediaTitle} onSaved={(m) => setItems((x) => [m, ...x].slice(0, 8))} />
      {items.length > 0 ? (
        <ul className="mo-list">
          {items.map((m) => <MomentCard key={m.id} m={m} onChange={(n) => setItems((x) => x.map((y) => (y.id === n.id ? n : y)))} onDelete={(id) => setItems((x) => x.filter((y) => y.id !== id))} />)}
        </ul>
      ) : (
        <p className="sub">No moments logged{withheld ? " that you've reached yet" : ""}.</p>
      )}
      {withheld > 0 && <p className="sub">{withheld} {withheld === 1 ? "moment is" : "moments are"} after where you are — hidden by the Spoiler Shield.</p>}
    </>
  );
}
