import { notFound } from "next/navigation";
import { profileRow, publicAccess } from "@/lib/s5/profile/profile";
import { publicProfileProjection } from "@/lib/s5/profile/projection";
import { PublicProfileView } from "@/components/s5/profile/PublicProfileView";

export const dynamic = "force-dynamic";

const robots = () => (profileRow()?.allow_index === 1 ? { index: true, follow: false } : { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } });

export async function generateMetadata() {
  if (!publicAccess().ok) return { title: "Not found", robots: { index: false, follow: false } };
  const p = publicProfileProjection("/u");
  return { title: { absolute: p.displayName ? `${p.displayName} · Entertainment profile` : "Entertainment profile" }, description: p.bio.slice(0, 160) || undefined, robots: robots() };
}

/** The public profile: only when you made it public. Renders the projection, nothing else. */
export default function PublicProfilePage() {
  if (!publicAccess().ok) notFound();
  return (
    <main className="pp-page" id="main">
      <PublicProfileView profile={publicProfileProjection("/u")} />
    </main>
  );
}
