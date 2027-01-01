import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listRecentlyDeleted } from "@/lib/repo/eco/recovery";
import { RecentlyDeleted } from "@/components/s4/recovery/RecentlyDeleted";

export const metadata = { title: "Recently deleted" };

/** Private recovery history: exact deletes you can put back, kept for a fixed number of days. */
export default async function RecentlyDeletedPage() {
  await requireOwnerPage("/studio/recently-deleted");
  const data = listRecentlyDeleted({ limit: 30 });
  return (
    <Shell active="studio">
      <header className="page-head">
        <div>
          <h1>Recently deleted</h1>
          <p className="sub">
            Things you deleted in the last {data.retentionDays} days. Restoring puts them back exactly (same order, dates and links) and never overwrites anything newer.{" "}
            <Link href="/studio/health">Data health</Link>
          </p>
        </div>
      </header>
      <RecentlyDeleted initial={data} />
    </Shell>
  );
}
