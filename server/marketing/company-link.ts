/**
 * Links marketing contacts (prospects) to marketing companies, HubSpot-style.
 *
 * Kept free of `storage` so the one-off backfill script
 * (scripts/backfill-marketing-company-links.ts) can run it with nothing but
 * DATABASE_URL. storage.createProspect and the CSV import call it for every
 * new contact.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import {
  marketingCompanies,
  marketingProspects,
  type MarketingCompany,
  type MarketingProspect,
} from "@shared/schema";
import { extractDomainFromEmail, isFreeMailDomain, normalizeDomain } from "../lib/domains";

/** What linking a prospect would do, without doing it. */
export type CompanyLinkPlan =
  | { kind: "already_linked" | "deleted" | "no_company_info" }
  | { kind: "by_domain"; domain: string; name: string | null }
  | { kind: "by_name"; name: string };

export function planCompanyLink(
  prospect: Pick<MarketingProspect, "companyId" | "deletedAt" | "email">,
  companyName?: string | null,
): CompanyLinkPlan {
  if (prospect.companyId) return { kind: "already_linked" };
  if (prospect.deletedAt) return { kind: "deleted" };
  const name = companyName?.trim() || null;
  const domain = extractDomainFromEmail(prospect.email);
  if (domain && !isFreeMailDomain(domain)) return { kind: "by_domain", domain, name };
  if (name) return { kind: "by_name", name };
  return { kind: "no_company_info" };
}

/**
 * Links a prospect that has no company:
 *   1. a work email's domain → the org's company with that domain, created
 *      (named after the domain, or `companyName` when given) if there is none;
 *   2. otherwise a `companyName` (e.g. an import's Company column) → the
 *      org's live company of that name, created if there is none.
 * Free-mail domains (gmail.com, …) never create a company. Set-only: an
 * existing companyId is never changed, and a soft-deleted company is never
 * linked or brought back. Returns the prospect as it now stands.
 */
export async function linkProspectToCompany(
  prospect: MarketingProspect,
  opts: { companyName?: string | null } = {},
): Promise<MarketingProspect> {
  const plan = planCompanyLink(prospect, opts.companyName);
  // Auto-created companies carry no brand: a domain is unique per org, so
  // one company is shared by every brand whose contacts work there, and
  // the brand-filtered company list already finds it through those
  // contacts. Stamping the first contact's brand would be arbitrary.
  let company: MarketingCompany | undefined;
  if (plan.kind === "by_domain") {
    company = await findOrCreateMarketingCompanyByDomain(
      prospect.orgId, null, plan.domain, plan.name ?? undefined,
    );
  } else if (plan.kind === "by_name") {
    company = await findOrCreateMarketingCompanyByName(prospect.orgId, null, plan.name);
  }
  if (!company || company.deletedAt) return prospect;
  const [updated] = await db
    .update(marketingProspects)
    .set({ companyId: company.id, updatedAt: new Date() })
    .where(and(
      eq(marketingProspects.id, prospect.id),
      eq(marketingProspects.orgId, prospect.orgId),
      isNull(marketingProspects.companyId),
    ))
    .returning();
  return updated ?? prospect;
}

/**
 * The org's company for this domain, deleted ones included (the unique index
 * covers them). Domains are stored in lower case, so this compares them as they
 * are: wrapping the column in lower() would scan the whole table for every row
 * of an import.
 */
export async function findMarketingCompanyByDomainAnyState(
  orgId: string,
  domain: string,
): Promise<MarketingCompany | undefined> {
  const [row] = await db
    .select()
    .from(marketingCompanies)
    .where(and(eq(marketingCompanies.orgId, orgId), eq(marketingCompanies.domain, domain.toLowerCase())))
    .limit(1);
  return row;
}

/** Names a live company still called by its domain, once a contact brings the real name. */
async function nameAfterDomainOnly(company: MarketingCompany, name?: string): Promise<MarketingCompany> {
  const clean = name?.trim();
  if (!clean || company.deletedAt || company.name !== company.domain) return company;
  const [named] = await db
    .update(marketingCompanies)
    .set({ name: clean, updatedAt: new Date() })
    .where(and(eq(marketingCompanies.id, company.id), eq(marketingCompanies.name, company.name)))
    .returning();
  return named ?? company;
}

/**
 * The org's company for a domain, created when missing. Safe under
 * concurrent imports: the insert yields to the unique index and the winner
 * is re-read.
 */
export async function findOrCreateMarketingCompanyByDomain(
  orgId: string,
  brandId: string | null,
  domain: string,
  name?: string,
): Promise<MarketingCompany> {
  const normalized = normalizeDomain(domain);
  if (!normalized) throw new Error(`Invalid domain: ${domain}`);
  const existing = await findMarketingCompanyByDomainAnyState(orgId, normalized);
  if (existing) return nameAfterDomainOnly(existing, name);
  const [created] = await db
    .insert(marketingCompanies)
    .values({ orgId, brandId, name: name?.trim() || normalized, domain: normalized })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const winner = await findMarketingCompanyByDomainAnyState(orgId, normalized);
  if (!winner) throw new Error(`Could not create company for ${normalized}`);
  return winner;
}

/**
 * The org's live company with this name (case-insensitive), created when
 * missing. No unique index covers names, so concurrent imports take a lock on
 * this org + name: the second one waits, then finds the first one's company.
 */
export async function findOrCreateMarketingCompanyByName(
  orgId: string,
  brandId: string | null,
  name: string,
): Promise<MarketingCompany> {
  const clean = name.trim();
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('marketing_company_name:' || ${orgId}::text || ':' || lower(${clean}::text)))`,
    );
    const [existing] = await tx
      .select()
      .from(marketingCompanies)
      .where(and(
        eq(marketingCompanies.orgId, orgId),
        sql`lower(${marketingCompanies.name}) = lower(${clean})`,
        isNull(marketingCompanies.deletedAt),
      ))
      .orderBy(asc(marketingCompanies.createdAt))
      .limit(1);
    if (existing) return existing;
    const [created] = await tx
      .insert(marketingCompanies)
      .values({ orgId, brandId, name: clean })
      .returning();
    return created;
  });
}
