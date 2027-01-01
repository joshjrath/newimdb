import Link from "next/link";
import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listMemories, memoryArchive } from "@/lib/s4/memory/memories";
import { MemoryVault } from "@/components/s4/memory/MemoryVault";

export const metadata = { title: "Memory Vault" };
export const dynamic = "force-dynamic";

export default async function MemoriesPage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  await requireOwnerPage("/memories");
  const focus = Number((await searchParams).m) || undefined;
  const list = listMemories({ limit: focus ? 200 : 40 });
  return (
    <Shell active="diary">
      <header className="page-head">
        <div>
          <h1>Memory Vault</h1>
          <p className="sub">Your memories, in your words and only as precisely dated as you remember them.</p>
        </div>
        <nav className="mo-head-links" aria-label="Related">
          <Link className="btn small" href="/diary">Diary</Link>
          <Link className="btn small" href="/moments">Moments</Link>
          <Link className="btn small" href="/wiki">Wiki</Link>
        </nav>
      </header>
      <MemoryVault initial={{ ...list, archive: memoryArchive() }} focus={focus} />
    </Shell>
  );
}
