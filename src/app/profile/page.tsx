import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { ACCENTS, getOwnerProfile, listProfileLinks, SECTION_ENTITY, SECTION_LABEL } from "@/lib/s5/profile/profile";
import { profileCandidates } from "@/lib/s5/profile/candidates";
import { publicProfileProjection } from "@/lib/s5/profile/projection";
import { ProfileEditor } from "@/components/s5/profile/ProfileEditor";
import { PublicProfileView } from "@/components/s5/profile/PublicProfileView";

export const metadata = { title: "Entertainment Profile" };
export const dynamic = "force-dynamic";

/** Owner-only: edit the profile beside an exact preview of what a visitor would see. */
export default async function ProfilePage() {
  await requireOwnerPage("/profile");
  const profile = getOwnerProfile();
  const preview = publicProfileProjection("/profile");
  const state = profile.visibility === "private" ? "Private — only you can see this." : profile.visibility === "unlisted" ? "Unlisted — visible to people with one of your links." : "Public — visible to anyone at /u.";
  return (
    <Shell active="profile">
      <header className="page-head">
        <div>
          <h1>Entertainment Profile</h1>
          <p className="sub">A cinematic page of the things you love, to keep for yourself or share. Journals, memories, notes, watch dates, services and anything about other people are never part of it.</p>
        </div>
        {profile.visibility === "public" && <Link className="btn ghost" href="/u" target="_blank" rel="noopener">Open /u</Link>}
      </header>
      <div className="pe-layout">
        <ProfileEditor
          profile={profile}
          links={listProfileLinks()}
          candidates={profileCandidates()}
          accents={ACCENTS}
          labels={SECTION_LABEL}
          entities={SECTION_ENTITY}
        />
        <section className="pe-preview" aria-label="Preview: exactly what a visitor sees">
          <div className="pe-preview-bar"><span className="mv-label">What a visitor sees</span><span className={`pe-state v-${profile.visibility}`}>{state}</span></div>
          <PublicProfileView profile={preview} preview />
        </section>
      </div>
    </Shell>
  );
}
