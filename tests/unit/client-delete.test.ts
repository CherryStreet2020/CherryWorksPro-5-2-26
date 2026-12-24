import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { TEST_BASE as BASE } from "../helpers/base";

let cookie = "";
let csrfToken = "";
const leftovers: string[] = [];

async function api(method: string, path: string, body?: object) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Cookie: cookie, "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function clientWithHistory(name: string): Promise<string> {
  const client = await api("POST", "/api/clients", { name: `${name} ${Date.now()}` });
  expect(client.status, JSON.stringify(client.body)).toBe(200);
  const id = client.body.id as string;
  const contact = await api("POST", `/api/clients/${id}/contacts`, { firstName: "Dana", lastName: "Keep" });
  expect(contact.status, JSON.stringify(contact.body)).toBeLessThan(300);
  // A note also writes an activity row, the kind that used to break the delete.
  const note = await api("POST", `/api/clients/${id}/notes`, { body: "Prefers email" });
  expect(note.status, JSON.stringify(note.body)).toBeLessThan(300);
  return id;
}

beforeAll(async () => {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "admin.test@cwpro.dev", password: "admin123" }),
  });
  cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  csrfToken = res.headers.get("x-csrf-token") || "";
});

afterAll(async () => {
  for (const path of leftovers) await api("DELETE", path);
});

describe("DELETE /api/clients/:id", () => {
  it("removes a client together with its contacts, notes and activity", async () => {
    const id = await clientWithHistory("Delete With History");
    const activities = await api("GET", `/api/clients/${id}/activities`);
    expect(JSON.stringify(activities.body)).toContain(id);

    const del = await api("DELETE", `/api/clients/${id}`);
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect((await api("GET", `/api/clients/${id}`)).status).toBe(404);
  });

  it("refuses when a recurring invoice exists, and keeps the contacts and notes", async () => {
    const id = await clientWithHistory("Refuse Recurring");
    const template = await api("POST", "/api/recurring-templates", {
      clientId: id,
      frequency: "MONTHLY",
      nextIssueDate: "2099-01-01",
      templateLines: [{ description: "Retainer", quantity: 1, unitRate: 100 }],
    });
    expect(template.status, JSON.stringify(template.body)).toBeLessThan(300);
    leftovers.push(`/api/recurring-templates/${template.body.id}`, `/api/clients/${id}`);

    const del = await api("DELETE", `/api/clients/${id}`);
    expect(del.status, JSON.stringify(del.body)).toBe(409);
    expect(del.body.message).toContain("recurring invoices");
    expect((await api("GET", `/api/clients/${id}/contacts`)).body).toHaveLength(1);
    expect((await api("GET", `/api/clients/${id}/notes`)).body).toHaveLength(1);
  });
});
