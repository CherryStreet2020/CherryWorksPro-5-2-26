/**
 * One-off: link existing marketing contacts (prospects) to companies by
 * their email domain, the same rule new contacts and imports now follow
 * (server/marketing/company-link.ts).
 *
 * Contacts that already have a company, are deleted, have no email, or use a
 * free-mail address (gmail.com, …) are left alone. A domain whose company was
 * deleted is not linked and not brought back.
 *
 * Reports only, by default. Changes nothing until run with --apply.
 *
 *   npx tsx scripts/backfill-marketing-company-links.ts                 # report
 *   npx tsx scripts/backfill-marketing-company-links.ts --org=<orgId>   # one org
 *   npx tsx scripts/backfill-marketing-company-links.ts --apply         # do it
 *
 * Needs only DATABASE_URL. Safe to run again: a second --apply finds nothing
 * left to link.
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db, pool } from "../server/db";
import { marketingProspects, orgs } from "../shared/schema";
import {
  findMarketingCompanyByDomainAnyState,
  linkProspectToCompany,
  planCompanyLink,
} from "../server/marketing/company-link";

const APPLY = process.argv.includes("--apply");
const ORG = process.argv.find((a) => a.startsWith("--org="))?.slice("--org=".length);

async function main() {
  console.log(APPLY ? "=== APPLY: contacts will be linked ===\n" : "=== REPORT ONLY: nothing will change (add --apply to link) ===\n");

  const wheres = [
    isNull(marketingProspects.companyId),
    isNull(marketingProspects.deletedAt),
    isNotNull(marketingProspects.email),
  ];
  if (ORG) wheres.push(eq(marketingProspects.orgId, ORG));
  const rows = await db.select().from(marketingProspects).where(and(...wheres));

  const orgNames = new Map((await db.select({ id: orgs.id, name: orgs.name }).from(orgs)).map((o) => [o.id, o.name]));

  type DomainInfo = { orgId: string; domain: string; contacts: number; existing: "none" | "live" | "deleted" };
  const domains = new Map<string, DomainInfo>();
  let freeMailOrNoDomain = 0;
  for (const p of rows) {
    const plan = planCompanyLink(p);
    if (plan.kind !== "by_domain") { freeMailOrNoDomain++; continue; }
    const key = `${p.orgId}|${plan.domain}`;
    const d = domains.get(key) ?? { orgId: p.orgId, domain: plan.domain, contacts: 0, existing: "none" as const };
    d.contacts++;
    domains.set(key, d);
  }
  for (const d of Array.from(domains.values())) {
    const co = await findMarketingCompanyByDomainAnyState(d.orgId, d.domain);
    d.existing = !co ? "none" : co.deletedAt ? "deleted" : "live";
  }

  const all = Array.from(domains.values());
  const toCreate = all.filter((d) => d.existing === "none");
  const toReuse = all.filter((d) => d.existing === "live");
  const blocked = all.filter((d) => d.existing === "deleted");
  const linkable = toCreate.concat(toReuse).reduce((n, d) => n + d.contacts, 0);

  console.log(`Contacts with no company:          ${rows.length}`);
  console.log(`  would be linked:                 ${linkable}`);
  console.log(`  skipped (free-mail / bad email): ${freeMailOrNoDomain}`);
  console.log(`  skipped (company was deleted):   ${blocked.reduce((n, d) => n + d.contacts, 0)}`);
  console.log(`Companies that would be created:   ${toCreate.length}`);
  console.log(`Existing companies reused:         ${toReuse.length}\n`);

  const byOrg = new Map<string, number>();
  for (const d of toCreate.concat(toReuse)) byOrg.set(d.orgId, (byOrg.get(d.orgId) ?? 0) + d.contacts);
  for (const [orgId, n] of Array.from(byOrg.entries())) {
    console.log(`  ${orgNames.get(orgId) ?? orgId}: ${n} contacts`);
  }

  const top = toCreate.concat(toReuse).sort((a, b) => b.contacts - a.contacts).slice(0, 15);
  if (top.length > 0) {
    console.log("\nLargest companies by contacts to link:");
    for (const d of top) console.log(`  ${d.domain.padEnd(36)} ${String(d.contacts).padStart(4)}  ${d.existing === "none" ? "(new)" : "(exists)"}`);
  }

  if (!APPLY) {
    console.log("\nNothing changed. Re-run with --apply to link these contacts.");
    return;
  }

  let linked = 0;
  let failed = 0;
  for (const p of rows) {
    if (planCompanyLink(p).kind !== "by_domain") continue;
    try {
      const after = await linkProspectToCompany(p);
      if (after.companyId) linked++;
    } catch (err) {
      failed++;
      console.error(`  failed for prospect ${p.id}:`, err instanceof Error ? err.message : err);
    }
  }
  console.log(`\nLinked ${linked} contacts.${failed ? ` ${failed} failed (see above).` : ""}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
