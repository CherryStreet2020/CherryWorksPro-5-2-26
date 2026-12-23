/**
 * Shared E2E auth + CSRF helpers (Task #431).
 *
 * Centralises the boilerplate copy-pasted across ~30 specs in `e2e/`
 * so future specs can author against a stable surface. Mirrors the
 * conventions in `e2e/dashboard-kpi.spec.ts` (the canonical reference
 * spec).
 *
 * There is ONE shared-admin password, `ADMIN_PASS`. `e2e/global-setup.ts`
 * sets the seeded admin to it before every run. Specs must import it from
 * here: a spec that guesses wrong gets a 401, and a handful of those locks
 * the shared account, which then fails every later spec with a 429.
 */
import { expect, request as pwRequest, type APIRequestContext, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";

export const BASE = `http://localhost:${process.env.PORT || 5000}`;

/**
 * Generate a per-test source IP. The Express app runs with
 * `trust proxy = 1`, so `X-Forwarded-For` becomes `req.ip` and is
 * what `express-rate-limit`'s default keyGenerator hashes on.
 * Returning a fresh IP per test isolates per-IP rate limiters
 * (signupLimiter, forgotPasswordLimiter, passwordChangeLimiter,
 * loginLimiter) so the suite runs in a single workflow without
 * spec-to-spec budget pollution.
 */
export function freshIp(): string {
  const b = randomBytes(2);
  return `198.51.${b[0]}.${(b[1] % 254) + 1}`;
}

/**
 * Returns a fresh APIRequestContext that the server sees as
 * coming from a brand-new client IP — bypassing per-IP rate
 * limits without touching the limiter implementation.
 */
export async function freshApiContext(opts: { ip?: string } = {}): Promise<APIRequestContext> {
  const ip = opts.ip ?? freshIp();
  return pwRequest.newContext({
    baseURL: BASE,
    extraHTTPHeaders: { "X-Forwarded-For": ip },
  });
}
export const ADMIN_EMAIL = "dean@cherrystconsulting.com";
export const ADMIN_PASS = "admin123";

export async function loginApi(
  request: APIRequestContext,
  email = ADMIN_EMAIL,
  password = ADMIN_PASS,
): Promise<string> {
  const r = await request.post(`${BASE}/api/auth/login`, {
    data: { email, password },
  });
  expect(r.status(), `login as ${email} failed`).toBe(200);
  // Multi-org cold pick: a 200 with `{needsOrgPick: true, orgs}` does
  // NOT establish a session — we have to re-POST with `orgSlug` set
  // to one of the returned options. Otherwise every CSRF-protected
  // call afterwards 401s.
  try {
    const body = await r.json();
    if (body && body.needsOrgPick && Array.isArray(body.orgs) && body.orgs.length > 0) {
      const orgSlug = body.orgs[0].slug;
      const r2 = await request.post(`${BASE}/api/auth/login`, {
        data: { email, password, orgSlug },
      });
      expect(r2.status(), `org-pick login as ${email}/${orgSlug} failed`).toBe(200);
    }
  } catch {
    // Body wasn't JSON or was empty — single-org login already
    // succeeded; nothing to follow up on.
  }
  return password;
}

export async function getCsrfToken(
  request: APIRequestContext,
): Promise<string> {
  const r = await request.get(`${BASE}/api/csrf-token`);
  expect(r.status()).toBe(200);
  return r.headers()["x-csrf-token"] || "";
}

export async function loginViaPage(
  page: Page,
  email = ADMIN_EMAIL,
  password = ADMIN_PASS,
): Promise<void> {
  await page.goto("/login");
  await page.waitForSelector('[data-testid="input-email"]', { timeout: 15000 });
  await page.fill('[data-testid="input-email"]', email);
  await page.fill('[data-testid="input-password"]', password);
  await page.click('[data-testid="button-login"]');
  // Either the dashboard renders or the login error appears.
  try {
    await page.waitForLoadState("networkidle", { timeout: 15000 });
  } catch {
    /* networkidle can be flaky on streaming responses */
  }
  // Multi-org users land on the workspace picker
  // (`button-org-pick-<slug>`). Wait briefly and click the first
  // option so callers always end up signed into a real org. Use
  // `waitFor` (not `isVisible`) to avoid racing React paint.
  const orgPick = page.locator('[data-testid^="button-org-pick-"]').first();
  try {
    await orgPick.waitFor({ state: "visible", timeout: 3000 });
    await orgPick.click();
    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => undefined);
  } catch {
    // No picker rendered — single-org user, nothing to do.
  }
}

export async function apiPost(
  request: APIRequestContext,
  csrf: string,
  path: string,
  data?: Record<string, unknown>,
) {
  return request.post(`${BASE}${path}`, {
    data,
    headers: { "X-CSRF-Token": csrf },
  });
}

export async function apiDelete(
  request: APIRequestContext,
  csrf: string,
  path: string,
) {
  return request.delete(`${BASE}${path}`, {
    headers: { "X-CSRF-Token": csrf },
  });
}
