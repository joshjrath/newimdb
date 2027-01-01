import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listChallenges } from "@/lib/s4/track/challenges";
import { ChallengesBoard } from "@/components/s4/track/ChallengesBoard";
import { listLists } from "@/lib/repo/lists";
import { listFranchises } from "@/lib/repo/eco/franchises";
import { getDb } from "@/lib/db";
import { timeZoneOf } from "@/lib/analytics/ledger";
import { todayIn } from "@/lib/analytics/time";

export const metadata = { title: "Challenges" };

export default async function ChallengesPage() {
  await requireOwnerPage("/challenges");
  const db = getDb();
  const { active, history } = listChallenges(db);
  return (
    <Shell active="lists">
      <header className="page-head">
        <div>
          <p className="eyebrow">Collections</p>
          <h1>Challenges</h1>
          <p className="sub">Goals you set yourself: finish a collection or a franchise, a kind of title in a season, or anything your goals can count. Progress comes only from what you recorded.</p>
        </div>
      </header>
      <ChallengesBoard
        active={active}
        history={history}
        lists={listLists(db).map((l) => ({ id: l.id, name: l.name, count: l.count }))}
        franchises={listFranchises(db).map((f) => ({ id: f.id, name: f.name, count: f.members.length }))}
        today={todayIn(timeZoneOf(db))}
      />
    </Shell>
  );
}
