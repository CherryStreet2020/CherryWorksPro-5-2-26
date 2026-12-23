/**
 * Turns a contact activity's payload into label/value lines a person can
 * read, in place of the raw JSON the timelines used to show. Internal ids
 * and delivery plumbing (message ids, attempt numbers, transport) are left
 * out; unknown keys are shown with a readable label so nothing new is lost.
 */
export type ActivityDetail = { label: string; value: string };

const HIDDEN_KEYS = new Set([
  "transport",
  "provider_message_id",
  "attempt_id",
  "attempt_number",
  "step_id",
  "tag_id",
  "campaign_id",
  "sequence_id",
  "segment_id",
  "company_id",
  "companyId",
  "prospect_id",
  "actorId",
]);

const LABELS: Record<string, string> = {
  body: "Note",
  notes: "Notes",
  outcome: "Outcome",
  subject: "Subject",
  body_preview: "Message",
  duration_minutes: "Duration",
  campaign_name: "Campaign",
  sequence_name: "Sequence",
  step_index: "Step",
  tag_name: "Tag",
  segment_name: "Segment",
  url: "Link",
  source: "Source",
  count: "Contacts",
  file_name: "File",
  via: "How",
  domain: "Domain",
};

const SOURCE_LABELS: Record<string, string> = {
  email_link: "Unsubscribe link in an email",
  bulk_action: "Bulk action on the contacts list",
  auto_domain: "Matched by email domain",
};

function humanize(key: string): string {
  const spaced = key.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatValue(key: string, value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (key === "duration_minutes" && typeof value === "number") {
    return value >= 60 ? `${Math.floor(value / 60)} h ${value % 60} min` : `${value} min`;
  }
  if (key === "step_index" && typeof value === "number") return `Step ${value + 1}`;
  if ((key === "source" || key === "via") && typeof value === "string") {
    return SOURCE_LABELS[value] ?? value;
  }
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return null; // nested objects carry nothing a reader needs here
}

export function activityDetails(_type: string, payload: Record<string, unknown> | null | undefined): ActivityDetail[] {
  if (!payload) return [];
  const out: ActivityDetail[] = [];
  for (const [key, raw] of Object.entries(payload)) {
    if (HIDDEN_KEYS.has(key)) continue;
    const value = formatValue(key, raw);
    if (value === null) continue;
    out.push({ label: LABELS[key] ?? humanize(key), value });
  }
  return out;
}
