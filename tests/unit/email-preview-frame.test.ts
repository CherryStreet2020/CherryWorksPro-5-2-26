import { describe, it, expect } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { sendEmailPreviewFrame } from "../../server/routes/marketing/email-preview-frame";

describe("email preview frame", () => {
  it("replaces the app's policy with one that shows an email's images and runs nothing", async () => {
    const app = express();
    // The app sets its own policy first, as server/routes.ts does in production.
    app.use((_req, res, next) => { res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self'"); next(); });
    app.get("/frame", sendEmailPreviewFrame);
    const server = app.listen(0, "127.0.0.1");
    try {
      await new Promise((r) => server.once("listening", r));
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/frame`);
      const csp = Object.fromEntries(res.headers.get("content-security-policy")!.split("; ").map((d) => {
        const [name, ...values] = d.split(" ");
        return [name, values];
      }));
      expect(csp["img-src"]).toContain("https:");
      expect(csp["default-src"]).toEqual(["'none'"]);
      expect(csp["script-src"]).toBeUndefined(); // falls back to default-src 'none'
      expect(csp["frame-ancestors"]).toEqual(["'self'"]);
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(await res.text()).toMatch(/^<!doctype html>/); // standards mode
    } finally {
      server.close();
    }
  });
});
