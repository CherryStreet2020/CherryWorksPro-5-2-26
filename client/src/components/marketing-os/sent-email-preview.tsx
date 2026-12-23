/**
 * Shows a campaign or sequence email the way it will be sent.
 *
 * The send path uses the body exactly as written, as the email's HTML
 * (server/marketing/scheduled-send.ts), then appends the unsubscribe
 * footer. So the body is rendered here as HTML, inside a sandboxed iframe:
 * no scripts run, nothing can reach this page, and the email's own styles
 * cannot leak into the app. The frame is a page from our server, not srcDoc,
 * so that the email's images load in production (see the route for why). The old preview showed the body as escaped
 * text inside a mock-up with a made-up greeting, button and signature.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { EMAIL_PREVIEW_FRAME_PATH } from "@shared/email-preview-frame";

export interface SentEmailPreviewProps {
  fromName: string;
  fromEmail: string;
  replyTo?: string | null;
  subject: string;
  /** The body as it will be sent (HTML, or text that will be sent as HTML). */
  body: string;
  /** One line about when this email goes out, shown under the subject. */
  timing?: string;
}

const MIN_HEIGHT = 160;
const MAX_HEIGHT = 900;

/** Plain text sent as HTML loses its line breaks; say so instead of hiding it. */
function looksLikeHtml(body: string): boolean {
  return /<\s*(html|body|p|div|table|br|a|h[1-6]|span|img)\b/i.test(body);
}

export function SentEmailPreview({ fromName, fromEmail, replyTo, subject, body, timing }: SentEmailPreviewProps) {
  const [height, setHeight] = useState(MIN_HEIGHT);
  const isEmpty = body.trim() === "";
  const isHtml = looksLikeHtml(body);

  const frameRef = useRef<HTMLIFrameElement>(null);
  const [loads, setLoads] = useState(0);

  const measure = useCallback(() => {
    const root = frameRef.current?.contentDocument?.documentElement;
    if (!root) return;
    // The root box, not scrollHeight: that is never less than the frame's own
    // height, so the preview could grow but never shrink again.
    const h = Math.ceil(root.getBoundingClientRect().height);
    setHeight(Math.min(Math.max(h, MIN_HEIGHT), MAX_HEIGHT));
  }, []);

  // The frame exists only while there is a body, so listeners are added each
  // time it loads rather than once on mount.
  const onFrameLoad = () => {
    const doc = frameRef.current?.contentDocument;
    if (!doc) return;
    // Images arrive after the text; `load` does not bubble, hence capture.
    doc.addEventListener("load", measure, true);
    // A link in a preview goes nowhere: following it would replace the email.
    doc.addEventListener("click", (e) => e.preventDefault());
    setLoads((n) => n + 1);
  };

  useEffect(() => {
    const doc = frameRef.current?.contentDocument;
    if (!loads || !doc?.documentElement) return;
    doc.documentElement.innerHTML = body;
    measure();
  }, [body, loads, measure]);

  return (
    <div
      className="rounded-xl border p-3"
      style={{ background: "var(--lux-surface-alt)", borderColor: "var(--lux-border)" }}
      data-testid="sent-email-preview"
    >
      {/* White in both themes: emails render on white in real inboxes. */}
      <div className="rounded-lg border border-black/10 bg-white text-neutral-900 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-black/5 text-xs space-y-0.5">
          <div className="text-neutral-500">
            From <span className="font-medium text-neutral-800">{fromName || "Sender name"}</span>{" "}
            &lt;{fromEmail || "sender@example.com"}&gt;
          </div>
          {replyTo && <div className="text-neutral-500">Replies go to {replyTo}</div>}
          <div className="text-sm font-semibold pt-1" data-testid="text-preview-subject">{subject || "(no subject)"}</div>
          {timing && <div className="text-neutral-500">{timing}</div>}
        </div>
        {isEmpty ? (
          <div className="px-4 py-10 text-center text-sm text-neutral-500">Write the email body to see it here.</div>
        ) : (
          <iframe
            ref={frameRef}
            onLoad={onFrameLoad}
            title="Email preview"
            // allow-same-origin only lets this page fill and measure the frame;
            // without allow-scripts nothing inside the email can run.
            sandbox="allow-same-origin"
            src={EMAIL_PREVIEW_FRAME_PATH}
            className="w-full block bg-white"
            style={{ height, border: 0 }}
            data-testid="frame-email-body"
          />
        )}
      </div>
      <p className="mt-2 text-[11px]" style={{ color: "var(--lux-text-muted)" }}>
        An unsubscribe link is added to the bottom of every email when it is sent.
        {!isEmpty && !isHtml && " This body has no HTML, so inboxes will run its lines together; use <p> or <br> for line breaks."}
      </p>
    </div>
  );
}

export default SentEmailPreview;
