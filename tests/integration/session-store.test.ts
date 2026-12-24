import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";
import session from "express-session";
import { pool } from "../../server/db";
import { SignOutSafeSessionStore } from "../../server/session-store";

let server: Server;
let base: string;
const sids: string[] = [];
let slowStarted: () => void;
let finishSlow: () => void;

beforeAll(async () => {
  const app = express();
  app.use(session({
    store: new SignOutSafeSessionStore({ pool, createTableIfMissing: true, tableName: "session", pruneSessionInterval: false }),
    secret: "test", resave: false, saveUninitialized: false, cookie: { maxAge: 60_000 },
  }));
  app.use((req, _res, next) => {
    if (req.session.userId) req.session.lastActivity = Date.now() + Math.random();
    next();
  });
  app.post("/login", (req, res) => req.session.regenerate(() => {
    req.session.userId = "someone";
    sids.push(req.sessionID);
    res.json({ ok: true });
  }));
  app.post("/logout", (req, res) => req.session.destroy(() => res.json({ ok: true })));
  app.get("/me", (req, res) => res.sendStatus(req.session.userId ? 200 : 401));
  app.get("/slow", async (_req, res) => {
    const finish = new Promise<void>((r) => { finishSlow = r; });
    slowStarted();
    await finish;
    res.sendStatus(200);
  });
  await new Promise<void>((r) => { server = app.listen(0, "127.0.0.1", () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((r) => server.close(r));
  await pool.query(`DELETE FROM session WHERE sid = ANY($1)`, [sids]);
});

/** The session is saved before the last byte is sent, so read the whole reply. */
async function request(path: string, init: RequestInit) {
  const res = await fetch(base + path, init);
  await res.arrayBuffer();
  return res;
}

async function signIn() {
  const res = await request("/login", { method: "POST" });
  const cookie = res.headers.get("set-cookie")!.split(";")[0];
  return (path: string, method = "GET") => request(path, { method, headers: { cookie } });
}

describe("signed-in sessions", () => {
  it("stay saved from one request to the next", async () => {
    const call = await signIn();
    expect((await call("/me")).status).toBe(200);
    const saved = async () => (await pool.query(`SELECT sess->>'lastActivity' AS at FROM session WHERE sid = $1`, [sids.at(-1)])).rows[0].at;
    const before = await saved();
    expect((await call("/me")).status).toBe(200);
    expect(Number(await saved())).not.toBe(Number(before));
  });

  it("stay signed out when another request finishes after sign-out", async () => {
    const call = await signIn();
    const started = new Promise<void>((r) => { slowStarted = r; });
    const slow = call("/slow");
    await started;
    await call("/logout", "POST");
    finishSlow();
    expect((await slow).status).toBe(200);
    expect((await call("/me")).status).toBe(401);
  });
});
