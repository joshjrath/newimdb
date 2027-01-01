import Link from "next/link";
import { isOwner } from "@/lib/guard";
import { Shell } from "@/components/Shell";

export const metadata = { title: "Not found" };

/** A few places to go instead, for the owner. */
const PLACES = [
  { href: "/watch/all", label: "Library" },
  { href: "/search", label: "Search everything" },
  { href: "/anime", label: "Anime HQ" },
  { href: "/franchises", label: "Franchises" },
  { href: "/history", label: "History" },
  { href: "/studio/recently-deleted", label: "Recently deleted" },
];

function Card({ owner }: { owner: boolean }) {
  return (
    <div className="ux-error" data-page="not-found">
      <div className="ux-error-card">
        <p className="ux-error-code">404 · Not found</p>
        <h1>There&apos;s nothing here.</h1>
        {owner ? (
          <>
            <p>This page doesn&apos;t exist, or what it showed has been deleted or merged. Nothing in your library was changed.</p>
            <p>If you deleted something in the last 14 days, it can be restored from Recently deleted.</p>
          </>
        ) : (
          <p>This link doesn&apos;t lead anywhere. It may have expired or been turned off by its owner.</p>
        )}
        <div className="toolbar">
          <Link className="btn primary" href={owner ? "/" : "/login"}>{owner ? "Go Home" : "Sign in"}</Link>
          {owner && <Link className="btn ghost" href="/search">Search</Link>}
        </div>
        {owner && (
          <nav className="ux-error-links" aria-label="Other places">
            {PLACES.map((p) => <Link key={p.href} href={p.href}>{p.label}</Link>)}
          </nav>
        )}
      </div>
    </div>
  );
}

/**
 * The styled 404. The owner gets it inside the app shell with places to go; anyone else (a
 * revoked share link, a mistyped public URL) gets a bare card that reveals nothing about the library.
 */
export default async function NotFound() {
  const owner = await isOwner().catch(() => false);
  if (!owner) return <main id="main" className="ux-bare"><Card owner={false} /></main>;
  return (
    <Shell>
      <Card owner />
    </Shell>
  );
}
