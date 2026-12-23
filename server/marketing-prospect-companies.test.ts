/**
 * Marketing OS Phase 1 — contacts (marketing_prospects) ↔ companies
 * (marketing_companies): auto-linking by email domain / company name,
 * the contacts list's company + tags + total count, the bulk-update
 * storage path, and the companies list's contact counts, brand reach
 * and deleted filter.
 *
 * Real DB, unique RUN_TAG per run, full cleanup afterwards.
 */
process.env.MARKETING_OS_ENABLED = "true";

import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { count, inArray } from "drizzle-orm";
import { storage } from "./storage";
import { db, pool } from "./db";
import { brands, marketingCompanies, marketingProspects, contactTagAssignments, contactTags } from "@shared/schema";
import { planCompanyLink, linkProspectToCompany } from "./marketing/company-link";
import { isFreeMailDomain } from "./lib/domains";
import { ensureFixtureOrgs } from "../tests/helpers/fixture-orgs";

const ORG_A = "c89d120d-1f07-4010-938f-070a0e13b8f2";
const ORG_B = "30cb6705-f98e-44c5-8e2a-fbe3f150a3eb";

const RUN_TAG = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const dom = (label: string) => `${label}-${RUN_TAG}.example`;

let brandA: { id: string };
let brandA2: { id: string };
let brandB: { id: string };
const prospectIds: string[] = [];
const brandIds: string[] = [];

async function newProspect(
  orgId: string,
  brandId: string,
  email: string | null,
  extra: Partial<Parameters<typeof storage.createProspect>[0]> = {},
  opts: { companyName?: string | null } = {},
) {
  const p = await storage.createProspect(
    { orgId, brandId, firstName: "T", lastName: RUN_TAG, email, ...extra },
    opts,
  );
  prospectIds.push(p.id);
  return p;
}

beforeAll(async () => {
  await ensureFixtureOrgs();
  brandA = await storage.createBrand({ orgId: ORG_A, name: `PCA ${RUN_TAG}`, slug: `pca-${RUN_TAG}` });
  brandA2 = await storage.createBrand({ orgId: ORG_A, name: `PCA2 ${RUN_TAG}`, slug: `pca2-${RUN_TAG}` });
  brandB = await storage.createBrand({ orgId: ORG_B, name: `PCB ${RUN_TAG}`, slug: `pcb-${RUN_TAG}` });
  brandIds.push(brandA.id, brandA2.id, brandB.id);
});

afterAll(async () => {
  // Companies created by these tests: every company a test prospect points at,
  // plus any carrying the run tag in its name or domain.
  const linked = prospectIds.length
    ? await db.select({ companyId: marketingProspects.companyId }).from(marketingProspects)
        .where(inArray(marketingProspects.id, prospectIds))
    : [];
  if (prospectIds.length) await db.delete(marketingProspects).where(inArray(marketingProspects.id, prospectIds));
  const all = await db.select({ id: marketingCompanies.id, name: marketingCompanies.name, domain: marketingCompanies.domain })
    .from(marketingCompanies).where(inArray(marketingCompanies.orgId, [ORG_A, ORG_B]));
  const ids = new Set(linked.map((l) => l.companyId).filter((x): x is string => !!x));
  for (const c of all) if (c.name.includes(RUN_TAG) || (c.domain ?? "").includes(RUN_TAG)) ids.add(c.id);
  if (ids.size) await db.delete(marketingCompanies).where(inArray(marketingCompanies.id, Array.from(ids)));
  await db.delete(contactTags).where(inArray(contactTags.brandId, brandIds));
  await db.delete(brands).where(inArray(brands.id, brandIds));
  await pool.end();
});

describe("planCompanyLink", () => {
  it("uses a work email's domain, then a company name, and skips free-mail", () => {
    expect(planCompanyLink({ companyId: null, deletedAt: null, email: "a@Acme.com" }))
      .toEqual({ kind: "by_domain", domain: "acme.com", name: null });
    expect(planCompanyLink({ companyId: null, deletedAt: null, email: "a@gmail.com" }, "Acme Inc"))
      .toEqual({ kind: "by_name", name: "Acme Inc" });
    expect(planCompanyLink({ companyId: null, deletedAt: null, email: "a@gmail.com" }))
      .toEqual({ kind: "no_company_info" });
    expect(planCompanyLink({ companyId: "x", deletedAt: null, email: "a@acme.com" }))
      .toEqual({ kind: "already_linked" });
    expect(planCompanyLink({ companyId: null, deletedAt: new Date(), email: "a@acme.com" }))
      .toEqual({ kind: "deleted" });
  });

  it("treats internet-provider mailboxes as free-mail", () => {
    for (const d of ["sbcglobal.net", "att.net", "comcast.net", "northstate.net", "rr.com", "citlink.net", "knology.net", "email.com"]) {
      expect(isFreeMailDomain(d)).toBe(true);
    }
    expect(isFreeMailDomain("millermetal.com")).toBe(false);
  });
});

describe("createProspect links a company", () => {
  it("creates one company per domain and reuses it for the next contact", async () => {
    const d = dom("acme");
    const p1 = await newProspect(ORG_A, brandA.id, `one@${d}`);
    const p2 = await newProspect(ORG_A, brandA.id, `two@${d.toUpperCase()}`);
    expect(p1.companyId).toBeTruthy();
    expect(p2.companyId).toBe(p1.companyId);
    const co = await storage.getMarketingCompany(p1.companyId!, ORG_A);
    expect(co?.domain).toBe(d);
    expect(co?.name).toBe(d);
    expect(co?.brandId).toBeNull(); // shared across brands: no brand stamp
  });

  it("names a new company from the import's Company column", async () => {
    const d = dom("named");
    const p = await newProspect(ORG_A, brandA.id, `x@${d}`, {}, { companyName: `Named Co ${RUN_TAG}` });
    const co = await storage.getMarketingCompany(p.companyId!, ORG_A);
    expect(co?.name).toBe(`Named Co ${RUN_TAG}`);
    expect(co?.domain).toBe(d);
  });

  it("links a free-mail contact by company name, matching case-insensitively", async () => {
    const name = `Byname ${RUN_TAG}`;
    const p1 = await newProspect(ORG_A, brandA.id, `n1-${RUN_TAG}@gmail.com`, {}, { companyName: name });
    const p2 = await newProspect(ORG_A, brandA.id, null, {}, { companyName: name.toUpperCase() });
    expect(p1.companyId).toBeTruthy();
    expect(p2.companyId).toBe(p1.companyId);
    const co = await storage.getMarketingCompany(p1.companyId!, ORG_A);
    expect(co?.domain).toBeNull();
  });

  it("renames a company still called by its domain once a contact brings the name", async () => {
    const d = dom("latename");
    const first = await newProspect(ORG_A, brandA.id, `a@${d}`);
    expect((await storage.getMarketingCompany(first.companyId!, ORG_A))?.name).toBe(d);
    await newProspect(ORG_A, brandA.id, `b@${d}`, {}, { companyName: "Late Name Inc" });
    expect((await storage.getMarketingCompany(first.companyId!, ORG_A))?.name).toBe("Late Name Inc");
    await newProspect(ORG_A, brandA.id, `c@${d}`, {}, { companyName: "Another Name" });
    expect((await storage.getMarketingCompany(first.companyId!, ORG_A))?.name).toBe("Late Name Inc");
  });

  it("tags more contacts at once than one insert statement can hold", async () => {
    const people = await db.insert(marketingProspects).values(Array.from({ length: 700 }, (_, i) => ({
      orgId: ORG_A, brandId: brandA.id, email: `bulk${i}@${dom("bulktag")}`,
    }))).returning({ id: marketingProspects.id });
    const tags = await db.insert(contactTags).values(Array.from({ length: 50 }, (_, i) => ({
      orgId: ORG_A, brandId: brandA.id, name: `Bulk ${i} ${RUN_TAG}`,
    }))).returning({ id: contactTags.id });
    const tagged = await storage.addTagsToContacts(ORG_A, brandA.id, people.map((p) => p.id), tags.map((t) => t.id));
    expect(tagged).toBe(700);
    const [{ n }] = await db.select({ n: count() }).from(contactTagAssignments)
      .where(inArray(contactTagAssignments.tagId, tags.map((t) => t.id)));
    await db.delete(marketingProspects).where(inArray(marketingProspects.id, people.map((p) => p.id)));
    expect(n).toBe(35_000);
  }, 30_000);

  it("creates one company when imports race on the same name", async () => {
    const name = `Raced ${RUN_TAG}`;
    const ps = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      newProspect(ORG_A, brandA.id, `race${i}-${RUN_TAG}@gmail.com`, {}, { companyName: i % 2 ? name : name.toUpperCase() })));
    expect(ps[0].companyId).toBeTruthy();
    expect(new Set(ps.map((p) => p.companyId)).size).toBe(1);
  });

  it("leaves free-mail contacts with no company name unlinked", async () => {
    const p = await newProspect(ORG_A, brandA.id, `solo-${RUN_TAG}@yahoo.com`);
    expect(p.companyId).toBeNull();
  });

  it("never overrides a company the caller chose", async () => {
    const chosen = await storage.createMarketingCompany({ orgId: ORG_A, brandId: brandA.id, name: `Chosen ${RUN_TAG}` });
    const p = await newProspect(ORG_A, brandA.id, `c@${dom("other")}`, { companyId: chosen.id });
    expect(p.companyId).toBe(chosen.id);
  });

  it("does not link to, or bring back, a deleted company", async () => {
    const d = dom("gone");
    const co = await storage.createMarketingCompany({ orgId: ORG_A, brandId: brandA.id, name: `Gone ${RUN_TAG}`, domain: d });
    await storage.softDeleteMarketingCompany(co.id, ORG_A);
    const p = await newProspect(ORG_A, brandA.id, `g@${d}`);
    expect(p.companyId).toBeNull();
    const after = await storage.getMarketingCompany(co.id, ORG_A);
    expect(after?.deletedAt).not.toBeNull();
  });

  it("keeps orgs apart: the same domain gives each org its own company", async () => {
    const d = dom("shared");
    const a = await newProspect(ORG_A, brandA.id, `a@${d}`);
    const b = await newProspect(ORG_B, brandB.id, `b@${d}`);
    expect(a.companyId).toBeTruthy();
    expect(b.companyId).toBeTruthy();
    expect(a.companyId).not.toBe(b.companyId);
  });
});

describe("backfill path (linkProspectToCompany on existing rows)", () => {
  it("links an unlinked contact once, and a second run changes nothing", async () => {
    const d = dom("backfill");
    // Insert directly, as the pre-Phase-1 import did, so it starts unlinked.
    const [raw] = await db.insert(marketingProspects)
      .values({ orgId: ORG_A, brandId: brandA.id, firstName: "B", lastName: RUN_TAG, email: `b@${d}` })
      .returning();
    prospectIds.push(raw.id);
    expect(raw.companyId).toBeNull();
    const first = await linkProspectToCompany(raw);
    expect(first.companyId).toBeTruthy();
    const second = await linkProspectToCompany(first);
    expect(second.companyId).toBe(first.companyId);
  });
});

describe("contacts list: company name, tags, total", () => {
  it("attaches the company's name and the contact's tags, and counts all matches", async () => {
    const d = dom("listco");
    const p1 = await newProspect(ORG_A, brandA2.id, `l1@${d}`, {}, { companyName: `ListCo ${RUN_TAG}` });
    const p2 = await newProspect(ORG_A, brandA2.id, `l2@${d}`);
    await newProspect(ORG_A, brandA2.id, `l3-${RUN_TAG}@gmail.com`);
    const tag = await storage.createTag({ orgId: ORG_A, brandId: brandA2.id, name: `T ${RUN_TAG}` });
    await storage.addSingleTagToContactAtomic(ORG_A, p1.id, tag.id, { actorId: null });

    const page = await storage.listProspectsByOrg(ORG_A, { brandId: brandA2.id, limit: 2, offset: 0 });
    expect(page).toHaveLength(2);
    expect(await storage.countProspectsByOrg(ORG_A, { brandId: brandA2.id, limit: 2 })).toBe(3);

    const rows = await storage.attachProspectRelations(ORG_A, [p1, p2]);
    expect(rows[0].companyName).toBe(`ListCo ${RUN_TAG}`);
    expect(rows[1].companyName).toBe(`ListCo ${RUN_TAG}`);
    expect(rows[0].tags.map((t) => t.id)).toEqual([tag.id]);
    expect(rows[1].tags).toEqual([]);
  });

  it("search matches the linked company's name", async () => {
    const hits = await storage.listProspectsByOrg(ORG_A, { brandId: brandA2.id, search: `ListCo ${RUN_TAG}` });
    expect(hits).toHaveLength(2);
  });
});

describe("bulkUpdateProspects", () => {
  it("sets the lifecycle stage on the org's own live contacts only", async () => {
    const mine = await newProspect(ORG_A, brandA.id, `bu1-${RUN_TAG}@gmail.com`);
    const theirs = await newProspect(ORG_B, brandB.id, `bu2-${RUN_TAG}@gmail.com`);
    const out = await storage.bulkUpdateProspects(ORG_A, [mine.id, theirs.id], { lifecycleStage: "nurture" });
    expect(out.map((r) => r.id)).toEqual([mine.id]);
    expect((await storage.getProspect(mine.id, ORG_A))?.lifecycleStage).toBe("nurture");
    expect((await storage.getProspect(theirs.id, ORG_B))?.lifecycleStage).toBe("lead");
  });

  it("unsubscribing keeps the first timestamp and reports the rest as skipped", async () => {
    const p = await newProspect(ORG_A, brandA.id, `bu3-${RUN_TAG}@gmail.com`);
    const first = await storage.bulkUpdateProspects(ORG_A, [p.id], { unsubscribedAt: new Date("2026-01-01T00:00:00Z") });
    expect(first).toHaveLength(1);
    const again = await storage.bulkUpdateProspects(ORG_A, [p.id], { unsubscribedAt: new Date() });
    expect(again).toHaveLength(0);
    expect((await storage.getProspect(p.id, ORG_A))?.unsubscribedAt?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("applies a stage sent with an unsubscribe to contacts already unsubscribed", async () => {
    const old = await newProspect(ORG_A, brandA.id, `bu4-${RUN_TAG}@gmail.com`);
    const fresh = await newProspect(ORG_A, brandA.id, `bu5-${RUN_TAG}@gmail.com`);
    await storage.bulkUpdateProspects(ORG_A, [old.id], { unsubscribedAt: new Date("2026-01-01T00:00:00Z") });
    const out = await storage.bulkUpdateProspects(ORG_A, [old.id, fresh.id], { lifecycleStage: "lost", unsubscribedAt: new Date() });
    expect(new Map(out.map((r) => [r.id, r.newlyUnsubscribed]))).toEqual(new Map([[old.id, false], [fresh.id, true]]));
    const [o, f] = await Promise.all([storage.getProspect(old.id, ORG_A), storage.getProspect(fresh.id, ORG_A)]);
    expect([o?.lifecycleStage, f?.lifecycleStage]).toEqual(["lost", "lost"]);
    expect(o?.unsubscribedAt?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(f?.unsubscribedAt).toBeTruthy();
  });
});

describe("companies list", () => {
  it("counts the brand's live contacts per company", async () => {
    const d = dom("counted");
    const p1 = await newProspect(ORG_A, brandA.id, `c1@${d}`);
    await newProspect(ORG_A, brandA.id, `c2@${d}`);
    const gone = await newProspect(ORG_A, brandA.id, `c3@${d}`);
    await storage.softDeleteProspect(gone.id, ORG_A);
    const rows = await storage.listMarketingCompaniesByOrg(ORG_A, { brandId: brandA.id, search: d });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(p1.companyId);
    expect(rows[0].contactsCount).toBe(2);
    expect(await storage.countProspectsByCompany(ORG_A, p1.companyId!)).toBe(2);
  });

  it("shows a brand the companies its contacts link to, even if another brand created them", async () => {
    const d = dom("crossbrand");
    const first = await newProspect(ORG_A, brandA.id, `x1@${d}`);
    await newProspect(ORG_A, brandA2.id, `x2@${d}`);
    const forA2 = await storage.listMarketingCompaniesByOrg(ORG_A, { brandId: brandA2.id, search: d });
    expect(forA2.map((c) => c.id)).toEqual([first.companyId]);
    expect(forA2[0].contactsCount).toBe(1);
  });

  it("keeps an auto-created company reachable after its last contact is unlinked or deleted", async () => {
    const d = dom("orphan");
    const p1 = await newProspect(ORG_A, brandA.id, `o1@${d}`);
    const p2 = await newProspect(ORG_A, brandA.id, `o2@${d}`);
    const seenBy = async (brandId: string) =>
      (await storage.listMarketingCompaniesByOrg(ORG_A, { brandId, search: d })).map((c) => c.id);

    // While a brand's contact links to it, only that brand sees it.
    expect(await seenBy(brandA.id)).toEqual([p1.companyId]);
    expect(await seenBy(brandA2.id)).toEqual([]);

    await storage.updateProspect(p1.id, ORG_A, { companyId: null });
    await storage.softDeleteProspect(p2.id, ORG_A);
    expect(await seenBy(brandA.id)).toEqual([p1.companyId]);
    expect(await seenBy(brandA2.id)).toEqual([p1.companyId]);
    expect(await storage.countMarketingCompaniesByOrg(ORG_A, { brandId: brandA.id, search: d })).toBe(1);
  });

  it("pages through same-named companies in a fixed order", async () => {
    const name = `Same Name ${RUN_TAG}`;
    const made = await db.insert(marketingCompanies)
      .values(Array.from({ length: 9 }, () => ({ orgId: ORG_A, brandId: brandA.id, name })))
      .returning({ id: marketingCompanies.id });
    const paged: string[] = [];
    for (let offset = 0; offset < 9; offset += 2) {
      const rows = await storage.listMarketingCompaniesByOrg(ORG_A, { brandId: brandA.id, search: name, limit: 2, offset });
      paged.push(...rows.map((r) => r.id));
    }
    expect(paged).toEqual(made.map((m) => m.id).sort());
  });

  it("filters active, deleted only, or all", async () => {
    const live = await storage.createMarketingCompany({ orgId: ORG_A, brandId: brandA.id, name: `Live ${RUN_TAG}`, domain: dom("live") });
    const dead = await storage.createMarketingCompany({ orgId: ORG_A, brandId: brandA.id, name: `Dead ${RUN_TAG}`, domain: dom("dead") });
    await storage.softDeleteMarketingCompany(dead.id, ORG_A);
    const ids = async (deleted: "exclude" | "only" | "all") =>
      (await storage.listMarketingCompaniesByOrg(ORG_A, { brandId: brandA.id, search: RUN_TAG, deleted }))
        .map((c) => c.id);
    expect(await ids("exclude")).toContain(live.id);
    expect(await ids("exclude")).not.toContain(dead.id);
    expect(await ids("only")).toContain(dead.id);
    expect(await ids("only")).not.toContain(live.id);
    expect(await ids("all")).toEqual(expect.arrayContaining([live.id, dead.id]));
  });

  it("lists a company's timeline from its contacts' activities", async () => {
    const d = dom("timeline");
    const p = await newProspect(ORG_A, brandA.id, `t@${d}`);
    await storage.createActivity({
      orgId: ORG_A, brandId: brandA.id, prospectId: p.id, type: "note", payload: { body: "hello" },
    } as any);
    const rows = await storage.listActivitiesByMarketingCompany(ORG_A, p.companyId!);
    expect(rows.some((r) => r.type === "note" && r.prospectId === p.id && r.contactName === `T ${RUN_TAG}`)).toBe(true);
  });
});
