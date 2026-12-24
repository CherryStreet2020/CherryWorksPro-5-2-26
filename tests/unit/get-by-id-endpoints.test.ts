import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { TEST_BASE as BASE } from "../helpers/base";
const LOGIN_EMAIL = "admin.test@cwpro.dev";
const LOGIN_PASSWORD = "admin123";
const FAKE_UUID = "00000000-0000-0000-0000-000000000000";

let cookies = "";
let csrfToken = "";
let clientId = "";
let realInvoiceId = "";
let realProjectId = "";

async function login() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: LOGIN_EMAIL, password: LOGIN_PASSWORD }),
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  cookies = setCookie.map((c: string) => c.split(";")[0]).join("; ");
  csrfToken = res.headers.get("x-csrf-token") || "";
}

function authHeaders(): Record<string, string> {
  return { Cookie: cookies };
}

async function create(path: string, body: object): Promise<string> {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
    body: JSON.stringify(body),
  });
  const created = await res.json();
  if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${JSON.stringify(created)}`);
  return created.id;
}

// Own project, not "whatever the list returns first": another file running in
// parallel can delete a borrowed one between the lookup and the check.
beforeAll(async () => {
  await login();
  const name = `Get By Id ${Date.now()}`;
  clientId = await create("/api/clients", { name });
  realProjectId = await create("/api/projects", { clientId, name, status: "ACTIVE" });

  // The invoice is borrowed: creating one here can take the number another
  // file's invoice is about to use (numbers are read, then saved separately).
  const invRes = await fetch(`${BASE}/api/invoices`, { headers: authHeaders() });
  const invoices = await invRes.json();
  if (invoices.length > 0) realInvoiceId = invoices[0].id;
});

afterAll(async () => {
  const paths = [`/api/projects/${realProjectId}`, `/api/clients/${clientId}`];
  for (const path of paths) {
    if (path.endsWith("/")) continue;
    await fetch(`${BASE}${path}`, { method: "DELETE", headers: { ...authHeaders(), "X-CSRF-Token": csrfToken } }).catch(() => {});
  }
});

describe("GET /api/invoices/:id", () => {
  it("200 — returns full invoice with line items for valid org-scoped id", async () => {
    expect(realInvoiceId).toBeTruthy();
    const res = await fetch(`${BASE}/api/invoices/${realInvoiceId}`, {
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.id).toBe(realInvoiceId);
    expect(body).toHaveProperty("number");
    expect(body).toHaveProperty("status");
    expect(body).toHaveProperty("clientId");
    expect(body).toHaveProperty("clientName");
    expect(body).toHaveProperty("subtotal");
    expect(body).toHaveProperty("total");
    expect(body).toHaveProperty("lines");
    expect(Array.isArray(body.lines)).toBe(true);
  });

  it("404 — cross-org isolation (non-existent UUID returns 404)", async () => {
    const res = await fetch(`${BASE}/api/invoices/${FAKE_UUID}`, {
      headers: authHeaders(),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.message).toBe("Invoice not found");
  });
});

describe("GET /api/projects/:id", () => {
  it("200 — returns full project detail for valid org-scoped id", async () => {
    expect(realProjectId).toBeTruthy();
    const res = await fetch(`${BASE}/api/projects/${realProjectId}`, {
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toHaveProperty("project");
    expect(body.project.id).toBe(realProjectId);
    expect(body.project).toHaveProperty("name");
    expect(body.project).toHaveProperty("clientId");
    expect(body.project).toHaveProperty("clientName");
    expect(body).toHaveProperty("members");
    expect(Array.isArray(body.members)).toBe(true);
    expect(body).toHaveProperty("stats");
  });

  it("404 — cross-org isolation (non-existent UUID returns 404)", async () => {
    const res = await fetch(`${BASE}/api/projects/${FAKE_UUID}`, {
      headers: authHeaders(),
    });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.message).toBe("Project not found");
  });
});
