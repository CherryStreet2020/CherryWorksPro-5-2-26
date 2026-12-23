/**
 * Lifecycle stages a marketing contact can be in. These are exactly the
 * values of the `marketing_prospect_lifecycle_stage` enum in shared/schema.ts;
 * the server refuses anything else.
 */
import type { LifecycleStage } from "@/components/marketing-os/premium/status-ribbon";

export const PROSPECT_LIFECYCLE_STAGES: ReadonlyArray<{ value: LifecycleStage; label: string }> = [
  { value: "lead",        label: "Lead" },
  { value: "mql",         label: "MQL" },
  { value: "sql",         label: "SQL" },
  { value: "opportunity", label: "Opportunity" },
  { value: "nurture",     label: "Nurture" },
  { value: "converted",   label: "Converted" },
  { value: "lost",        label: "Lost" },
];

export function isProspectLifecycleStage(v: unknown): v is LifecycleStage {
  return PROSPECT_LIFECYCLE_STAGES.some((s) => s.value === v);
}

export function lifecycleLabel(v: string | null | undefined): string {
  return PROSPECT_LIFECYCLE_STAGES.find((s) => s.value === v)?.label ?? (v || "—");
}
