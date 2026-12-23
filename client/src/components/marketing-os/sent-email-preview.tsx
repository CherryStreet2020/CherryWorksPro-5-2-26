/**
 * Shows a campaign or sequence email the way it will be sent.
 *
 * The send path uses the body exactly as written, as the email's HTML
 * (server/marketing/scheduled-send.ts), then appends the unsubscribe
 * footer. So the body is rendered here as HTML, inside a sandboxed iframe:
 * no scripts run, nothing can reach this page, and the email's own styles
 * cannot leak into the app. The old preview showed the body as escaped
 * text inside a mock-up with a made-up greeting, button and signature.
 */
import { useEffect, useRef, useState } from "react";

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
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(MIN_HEIGHT);
  const isEmpty = body.trim() === "";
  const isHtml = looksLikeHtml(body);

  // srcDoc changes on every keystroke; re-measure after each load.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measure = () => {
      const doc = frame.contentDocument;
      if (!doc?.body) return;
      const h = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight);
      setHeight(Math.min(Math.max(h, MIN_HEIGHT), MAX_HEIGHT));
    };
    frame.addEventListener("load", measure);
    return () => frame.removeEventListener("load", measure);
  }, []);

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
            title="Email preview"
            // allow-same-origin only lets this page measure the frame's height;
            // without allow-scripts nothing inside the email can run.
            sandbox="allow-same-origin"
            srcDoc={body}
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
