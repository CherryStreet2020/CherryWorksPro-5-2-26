import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { TEST_BASE as BASE } from "../helpers/base";

let cookie = "";
let csrfToken = "";
let clientId = "";
const invoiceIds: string[] = [];

async function api(method: string, path: string, body?: object) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Cookie: cookie, "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

beforeAll(async () => {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin.test@cwpro.dev", password: "admin123" }),
  });
  cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  csrfToken = res.headers.get("x-csrf-token") || "";
  clientId = (await api("POST", "/api/clients", { name: `Parallel Invoices ${Date.now()}` })).body.id;
});

afterAll(async () => {
  for (const id of invoiceIds) await api("DELETE", `/api/invoices/${id}`);
  if (clientId) await api("DELETE", `/api/clients/${clientId}`);
});

describe("invoice numbers", () => {
  it("are distinct when invoices are created and duplicated at the same moment", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const create = () => api("POST", "/api/invoices", { clientId, issuedDate: today, dueDate: today });

    const first = await create();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    invoiceIds.push(first.body.id);

    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        i % 2 ? create() : api("POST", `/api/invoices/${first.body.id}/duplicate`),
      ),
    );
    for (const r of results) if (r.body?.id) invoiceIds.push(r.body.id);

    expect(results.filter((r) => r.status !== 200).map((r) => r.body)).toEqual([]);
    const numbers = results.map((r) => r.body.number);
    expect(new Set([first.body.number, ...numbers]).size).toBe(13);
  });
});
