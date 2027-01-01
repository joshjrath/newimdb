import { requireOwnerPage } from "@/lib/guard";
import { Shell } from "@/components/Shell";
import { listServices, monthlyCost, upcomingRenewals } from "@/lib/repo/eco/services";
import { ServicesBoard } from "@/components/eco/social/ServicesBoard";
import { servicesInsight } from "@/lib/intel/services";
import { ServicesIntel } from "@/components/intel/services/ServicesIntel";

export const metadata = { title: "Services" };

export default async function ServicesPage() {
  await requireOwnerPage("/services");
  return (
    <Shell active="services">
      <header className="page-head">
        <div>
          <h1>Services</h1>
          <p className="sub">Your subscriptions, stores and platforms: what they cost, when they renew, and what you own versus what you can access.</p>
        </div>
      </header>
      <ServicesBoard initial={listServices()} monthly={monthlyCost()} renewals={upcomingRenewals(30).map((s) => ({ id: s.id, name: s.name, renewsOn: s.renewsOn!, costCents: s.costCents, currency: s.currency }))} />
      <ServicesIntel insight={servicesInsight()} />
    </Shell>
  );
}
