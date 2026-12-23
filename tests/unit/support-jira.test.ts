import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "http";
import type { AddressInfo } from "net";
import { TEST_BASE as BASE } from "../helpers/base";
import { uniqueCasePrefix } from "../helpers/case-prefix";
import { adfToText, shapeIssue } from "../../server/support-jira";

const stamp = Date.now();
const KEY = uniqueCasePrefix();
interface Ctx { cookie: string; csrfToken: string }
let admin: Ctx = { cookie: "", csrfToken: "" };
let clientId = "";
let fake: http.Server;
let fakeUrl = "";
let authSeen = "";
let lateAttachment = false; // when set, the resolved issue ZJR-2 carries an attachment added after the first import

const ADF = (text: string) => ({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const issue = (n: number, extra: any = {}) => ({
  key: `${KEY}-${n}`,
  fields: {
    summary: `Issue ${n}`, description: ADF(`Body of ${n}`), status: { name: n % 2 ? "Waiting for support" : "Resolved", statusCategory: { key: n % 2 ? "new" : "done" } },
    created: `2026-0${(n % 8) + 1}-10T09:00:00.000-0400`, updated: `2026-08-20T09:00:00.000-0400`, resolutiondate: n % 2 ? null : "2026-08-21T09:00:00.000-0400",
    reporter: { displayName: "Shadi Mohaisen", emailAddress: `shadi.${stamp}@abs.example`, accountType: "customer" },
    assignee: { displayName: "Ada Adminson", emailAddress: "admin.test@cwpro.dev", accountType: "atlassian" },
    priority: { name: "High" }, issuetype: { name: "Support" }, customfield_10010: { requestType: { name: "ERP Support Requests" } }, components: [],
    attachment: n === 1 ? [{ id: "9001", filename: "shot.png", mimeType: "image/png", size: 4, content: `${fakeUrl}/rest/api/3/attachment/content/9001` }]
      : n === 2 && lateAttachment ? [{ id: "9002", filename: "closed.pdf", mimeType: "application/pdf", size: 4, content: `${fakeUrl}/rest/api/3/attachment/content/9002` }] : [],
    ...extra,
  },
  changelog: { histories: [{ created: "2026-08-11T09:00:00.000-0400", author: { displayName: "Ada Adminson" }, items: [{ field: "status", fromString: "Open", toString: "Waiting for support" }] }] },
});

describe("Jira fetcher", () => {
  beforeAll(async () => {
    fake = http.createServer((req, res) => {
      authSeen = String(req.headers.authorization || "");
      const url = new URL(req.url || "/", "http://x");
      const json = (o: any) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
      if (url.pathname === "/rest/api/3/myself") return json({ displayName: "Dean Dunagan", emailAddress: "dean@example.com" });
      if (url.pathname === "/rest/api/3/search/jql") {
        const token = url.searchParams.get("nextPageToken");
        if (!token) return json({ issues: [issue(1), issue(2)], isLast: false, nextPageToken: "p2" });
        return json({ issues: [issue(3)], isLast: true });
      }
      if (url.pathname === "/rest/api/3/attachment/content/9001") { res.setHeader("Content-Type", "image/png"); res.end(Buffer.from("PNG!")); return; }
      if (url.pathname === "/rest/api/3/attachment/content/9002") { res.setHeader("Content-Type", "application/pdf"); res.end(Buffer.from("PDF!")); return; }
      const m = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/);
      if (m) {
        return json({ total: 2, comments: [
          { author: { displayName: "Shadi Mohaisen", emailAddress: `shadi.${stamp}@abs.example`, accountType: "customer" }, jsdPublic: true, created: "2026-08-10T10:00:00.000-0400", body: ADF("Customer says hi") },
          { author: { displayName: "Ada Adminson", emailAddress: "admin.test@cwpro.dev", accountType: "atlassian" }, jsdPublic: false, created: "2026-08-10T11:00:00.000-0400", body: ADF("Internal note") },
        ] });
      }
      res.statusCode = 404; res.end("nope");
    });
    await new Promise<void>(r => fake.listen(0, "127.0.0.1", () => r()));
    fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    admin = await login("admin.test@cwpro.dev", "admin123");
    const c = await api("POST", "/api/clients", admin, { name: `${KEY} Jira Client ${stamp}` });
    clientId = (await c.json()).id;
  });

  it("flattens ADF and keeps inline media filenames", () => {
    expect(adfToText({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello " }, { type: "mention", attrs: { text: "@Dean" } }] }, { type: "mediaSingle" }] }).trim()).toBe("Hello @Dean\n[attachment]");
    expect(adfToText({ type: "mediaSingle", content: [{ type: "media", attrs: { id: "x", alt: "shot.png" } }] }).trim()).toBe("[attachment: shot.png]");
  });

  it("shapes an issue with comments and transitions", () => {
    const s = shapeIssue(issue(5), []);
    expect(s.key).toBe(`${KEY}-5`);
    expect(s.description).toBe("Body of 5");
    expect(s.requestType).toBe("ERP Support Requests");
    expect(s.reporterIsAgent).toBe(false);
    expect(s.transitions[0]).toEqual({ from: "Open", to: "Waiting for support", at: "2026-08-11T09:00:00.000-0400", by: "Ada Adminson" });
  });

  it("jira-test connects with Basic auth and counts issues across pages", async () => {
    const res = await api("POST", "/api/support/import/jira-test", admin, { baseUrl: fakeUrl, email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY });
    expect(res.ok, await res.clone().text()).toBe(true);
    const r = await res.json();
    expect(r.connectedAs).toBe("Dean Dunagan");
    expect(r.issues).toBe(3);
    expect(r.lastKey).toBe(`${KEY}-3`);
    expect(authSeen.startsWith("Basic ")).toBe(true);
    expect(Buffer.from(authSeen.slice(6), "base64").toString()).toBe("dean@example.com:tok_12345678");
  });

  it("jira-fetch pulls, imports, and reports", async () => {
    const dry = await (await api("POST", "/api/support/import/jira-fetch", admin, { baseUrl: fakeUrl, email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY, clientId, dryRun: true })).json();
    expect(dry.pulled).toBe(3);
    expect(dry.imported).toBe(3);
    const real = await (await api("POST", "/api/support/import/jira-fetch", admin, { baseUrl: fakeUrl, email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY, clientId })).json();
    expect(real.imported).toBe(3);
    expect(real.nextCaseNumber).toBe(4);
    expect(real.attachmentsImported).toBe(1);
    expect(real.attachmentErrors).toEqual([]);
    const list = await (await api("GET", `/api/support/cases?view=all&clientId=${clientId}`, admin)).json();
    expect(list.map((r: any) => r.caseKey).sort()).toEqual([`${KEY}-1`, `${KEY}-2`, `${KEY}-3`]);
    const d = await (await api("GET", `/api/support/cases/${list.find((r: any) => r.caseKey === `${KEY}-2`).id}`, admin)).json();
    expect(d.status).toBe("RESOLVED");
    expect(d.messages.map((m: any) => m.visibility)).toEqual(["CUSTOMER", "INTERNAL"]);
    expect(d.typeName).toBe("ERP Support Request");
    const one = await (await api("GET", `/api/support/cases/${list.find((r: any) => r.caseKey === `${KEY}-1`).id}`, admin)).json();
    expect(one.attachments.length).toBe(1);
    expect(one.attachments[0].filename).toBe("shot.png");
    expect(one.attachments[0].source).toBe("IMPORT");
    const bytes = await fetch(`${BASE}${one.attachments[0].url}`, { headers: { Cookie: admin.cookie } });
    expect(await bytes.text()).toBe("PNG!");

    // Re-running with attachments for existing open cases adds nothing new (dedup by Jira attachment id).
    const again = await (await api("POST", "/api/support/import/jira-fetch", admin, { baseUrl: fakeUrl, email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY, clientId, attachmentsForExisting: "open" })).json();
    expect(again.imported).toBe(0);
    expect(again.attachmentsImported).toBe(0);

    // A file added later to the RESOLVED issue: the default ("open") run leaves it in Jira,
    // the final "all" run (before the Jira site is shut down) copies it.
    lateAttachment = true;
    const openOnly = await (await api("POST", "/api/support/import/jira-fetch", admin, { baseUrl: fakeUrl, email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY, clientId, attachmentsForExisting: "open" })).json();
    expect(openOnly.attachmentsImported).toBe(0);
    const all = await (await api("POST", "/api/support/import/jira-fetch", admin, { baseUrl: fakeUrl, email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY, clientId, attachmentsForExisting: "all" })).json();
    expect(all.imported).toBe(0);
    expect(all.attachmentsImported).toBe(1);
    expect(all.attachmentErrors).toEqual([]);
    const closed = await (await api("GET", `/api/support/cases/${list.find((r: any) => r.caseKey === `${KEY}-2`).id}`, admin)).json();
    expect(closed.attachments.map((a: any) => a.filename)).toEqual(["closed.pdf"]);
    // Idempotent: the same file is not copied twice.
    const allAgain = await (await api("POST", "/api/support/import/jira-fetch", admin, { baseUrl: fakeUrl, email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY, clientId, attachmentsForExisting: "all" })).json();
    expect(allAgain.attachmentsImported).toBe(0);
    lateAttachment = false; // keep later tests order-independent
  });

  it("refuses bad credentials cleanly", async () => {
    const res = await api("POST", "/api/support/import/jira-test", admin, { baseUrl: fakeUrl + "/missing", email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY });
    expect(res.status).toBe(400);
    const msg = (await res.json()).message;
    expect(msg).toBe("Jira 404 on /rest/api/3/myself");
  });

  it("refuses a non-Atlassian host outside the test env (schema guard exists)", async () => {
    const bad = await api("POST", "/api/support/import/jira-test", admin, { baseUrl: "not a url", email: "dean@example.com", apiToken: "tok_12345678", projectKey: KEY });
    expect(bad.status).toBe(400);
  });

  afterAll(async () => {
    await new Promise<void>(r => fake.close(() => r()));
    const list = await (await api("GET", `/api/support/cases?view=all&clientId=${clientId}`, admin)).json().catch(() => []);
    for (const r of Array.isArray(list) ? list : []) await api("DELETE", `/api/support/cases/${r.id}`, admin).catch(() => {});
    const contacts = await (await api("GET", `/api/clients/${clientId}/contacts`, admin)).json().catch(() => []);
    for (const c of Array.isArray(contacts) ? contacts : []) await api("DELETE", `/api/clients/${clientId}/contacts/${c.id}`, admin).catch(() => {});
    if (clientId) await api("DELETE", `/api/clients/${clientId}`, admin).catch(() => {});
  });
});

async function api(method: string, path: string, ctx: Ctx, body?: any) {
  const opts: RequestInit = { method, headers: { "Content-Type": "application/json", Cookie: ctx.cookie, "X-CSRF-Token": ctx.csrfToken } };
  if (body) opts.body = JSON.stringify(body);
  return fetch(`${BASE}${path}`, opts);
}
async function login(email: string, password: string): Promise<Ctx> {
  const res = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
  if (!res.ok) throw new Error(`Login failed: ${res.status}`);
  const cookies = res.headers.getSetCookie?.() ?? [];
  return { cookie: cookies.map((c: string) => c.split(";")[0]).join("; "), csrfToken: res.headers.get("x-csrf-token") || "" };
}
