import { notFound } from "next/navigation";
import { tokenAccess } from "@/lib/s5/profile/profile";
import { publicProfileProjection } from "@/lib/s5/profile/projection";
import { PublicProfileView } from "@/components/s5/profile/PublicProfileView";

export const dynamic = "force-dynamic";

type P = { params: Promise<{ token: string }> };

export async function generateMetadata({ params }: P) {
  const { token } = await params;
  const ok = tokenAccess(token).ok;
  const name = ok ? publicProfileProjection(`/p/${token}`).displayName : "";
  return { title: { absolute: ok ? (name ? `${name} · Entertainment profile` : "Entertainment profile") : "Not found" }, robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } } };
}

/**
 * An unlisted profile link. Works only while the link isn't revoked and the profile is unlisted or
 * public; otherwise it's simply not found (revocation takes effect on the next request).
 */
export default async function UnlistedProfilePage({ params }: P) {
  const { token } = await params;
  if (!tokenAccess(token, undefined, { touch: true }).ok) notFound();
  return (
    <main className="pp-page" id="main">
      <PublicProfileView profile={publicProfileProjection(`/p/${token}`)} />
    </main>
  );
}
