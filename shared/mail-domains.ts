/**
 * Consumer / shared mailbox domains. An address on one of these never identifies a
 * company: the demo form will not match it to a firm, and a client cannot list it as
 * an approved Help Center domain (anyone with a Gmail address would get in).
 */
export const SHARED_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "yahoo.com", "ymail.com", "rocketmail.com", "icloud.com", "me.com", "mac.com", "aol.com",
  "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.net", "gmx.us", "zoho.com",
  "mail.com", "email.com", "fastmail.com", "hey.com", "duck.com", "yandex.com",
  // Internet-provider mailboxes: home and small-shop addresses that name an
  // ISP, not the person's company.
  "att.net", "sbcglobal.net", "bellsouth.net", "pacbell.net", "prodigy.net", "swbell.net",
  "comcast.net", "verizon.net", "charter.net", "cox.net", "earthlink.net", "mindspring.com",
  "frontier.com", "frontiernet.net", "windstream.net", "centurylink.net", "q.com",
  "embarqmail.com", "roadrunner.com", "rr.com", "twc.com", "optonline.net", "juno.com",
  "netzero.net", "netzero.com", "mchsi.com", "suddenlink.net", "cableone.net",
  "northstate.net", "citlink.net", "knology.net", "tds.net", "ptd.net", "spectrum.net", "yahoo.co.uk", "aim.com",
]);

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Lower-cases and strips a leading "@" / whitespace. Returns null when not a valid public domain. */
export function normalizeDomain(raw: string): string | null {
  const d = String(raw ?? "").trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  return DOMAIN_RE.test(d) ? d : null;
}

export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  return at < 0 ? null : normalizeDomain(email.slice(at + 1));
}

export function isSharedMailDomain(domain: string): boolean {
  return SHARED_MAIL_DOMAINS.has(domain.toLowerCase());
}
