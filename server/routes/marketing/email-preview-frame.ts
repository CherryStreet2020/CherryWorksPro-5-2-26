/**
 * The empty page the campaign and sequence editors preview an email in.
 *
 * A page of its own because of its Content-Security-Policy. A srcDoc or blob:
 * frame inherits the app's policy, whose img-src lists only our own origin and
 * a few logo hosts, so in production every image hosted elsewhere would show
 * as broken although the sent email is fine. This policy lets an email's
 * images, styles and fonts load, and nothing else: no scripts, no requests, no
 * forms. The app's own policy stays as strict as it was.
 *
 * The page holds no data. The editor writes the draft into it in the browser
 * (client/src/components/marketing-os/sent-email-preview.tsx).
 */
import type { Express, Request, RequestHandler, Response } from "express";
import { EMAIL_PREVIEW_FRAME_PATH } from "@shared/email-preview-frame";
import { requireAuth } from "../middleware";
import { requireFeature } from "../../services/entitlements";

const flagGate: RequestHandler = requireFeature("marketing_os");

export const EMAIL_PREVIEW_CSP = [
  "default-src 'none'",
  "img-src https: http: data:",
  "style-src 'unsafe-inline' https:",
  "font-src https: data:",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join("; ");

export function sendEmailPreviewFrame(_req: Request, res: Response): void {
  res.setHeader("Content-Security-Policy", EMAIL_PREVIEW_CSP);
  // Image hosts must not learn which page of the app is open.
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.type("html").send("<!doctype html><html><head><title>Email preview</title></head><body></body></html>");
}

export function registerEmailPreviewFrameRoute(app: Express) {
  app.get(EMAIL_PREVIEW_FRAME_PATH, flagGate, requireAuth, sendEmailPreviewFrame);
}
