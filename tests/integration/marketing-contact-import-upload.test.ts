/**
 * Contact import accepts files far over the app-wide 1 MB body limit, but only
 * on its own path and only for people who may import.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { TEST_BASE as BASE_URL } from "../helpers/base";

type Session = { cookie: string; csrf: string };

const jar = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]);

async function anonymous(): Promise<Session> {
  const res = await fetch(`${BASE_URL}/api/csrf-token`);
  return { cookie: jar(res).join("; "), csrf: res.headers.get("x-csrf-token")! };
}

async function post(s: Session, path: string, body: unknown): Promise<Response> {
  return fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: s.cookie, "X-CSRF-Token": s.csrf },
    body: JSON.stringify(body),
  });
}

async function login(email: string, password: string): Promise<Session> {
  const anon = await anonymous();
  const res = await post(anon, "/api/auth/login", { email, password });
  expect(res.status).toBe(200);
  return {
    cookie: [anon.cookie, ...jar(res)].join("; "),
    csrf: res.headers.get("x-csrf-token") || anon.csrf,
  };
}

describe("contact import upload size", () => {
  const stamp = Date.now();
  const rows = Array.from({ length: 15_000 }, (_, i) => ({
    Email: `person-${i}@upload-${stamp}.test`,
    Company: `Company with a fairly long name number ${i}`,
  }));
  const payload = (brandId: string) => ({
    brandId,
    fileName: "big.csv",
    rows,
    mapping: { Email: "email", Company: "companyName" },
    dedupeStrategy: "update",
    dryRun: true,
  });
  let admin: Session;
  let team: Session;
  let brandId: string;

  beforeAll(async () => {
    const { pool } = await import("../../server/db");
    await pool.query(`
      INSERT INTO org_entitlements (org_id, feature, active, activated_at)
      SELECT id, 'marketing_os', true, now() FROM orgs WHERE slug = 'cwpro-dev-qa'
      ON CONFLICT (org_id, feature) DO UPDATE SET active = true
    `);
    admin = await login("admin.test@cwpro.dev", "admin123");
    team = await login("team.test@cwpro.dev", "team123");
    const brand = await post(admin, "/api/brands", { name: `Upload ${stamp}`, slug: `upload-${stamp}` });
    expect(brand.status).toBe(201);
    brandId = (await brand.json()).id;
    expect(JSON.stringify(payload(brandId)).length).toBeGreaterThan(1024 * 1024);
  }, 60_000);

  it("previews a file over 1 MB", async () => {
    const res = await post(admin, "/api/marketing/contacts/import", payload(brandId));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ created: rows.length, updated: 0, skipped: 0, errors: [] });
  }, 30_000);

  it("refuses people who may not import", async () => {
    const signedOut = await post(await anonymous(), "/api/marketing/contacts/import", payload(brandId));
    expect([401, 403, 404]).toContain(signedOut.status);
    const member = await post(team, "/api/marketing/contacts/import", payload(brandId));
    expect(member.status).toBe(403);
  }, 30_000);

  it("keeps the 1 MB limit on other routes", async () => {
    const res = await post(admin, "/api/marketing/contacts", { brandId, notes: "x".repeat(1024 * 1024 + 1) });
    expect(res.status).toBe(413);
  }, 30_000);
});
