import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { ListsIndex } from "@/components/lists/ListsIndex";
import { listLists } from "@/lib/repo/lists";

export const metadata = { title: "Collections" };

export default async function ListsPage() {
  await requireOwnerPage("/lists");
  return (
    <Shell active="lists">
      <header className="page-head">
        <div>
          <h1>Collections</h1>
          <p className="sub">Lists you curate and smart collections that fill themselves. Mix movies, shows, anime, games, books, manga and comics.</p>
        </div>
      </header>
      <ListsIndex initial={listLists()} />
    </Shell>
  );
}
