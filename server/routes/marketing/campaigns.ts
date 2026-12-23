/**
 * Sprint 2n — Marketing Campaigns + Sequences API.
 *
 * Campaigns are single-email drafts. Sequences chain multiple steps with
 * delays. Both surfaces are brand-scoped and gated behind the
 * `marketing_os` entitlement + ADMIN-or-MANAGER role, mirroring
 * segments/tags.
 */
import type { Express, Request, Response, RequestHandler } from "express";
import { z } from "zod";
import { storage } from "../../storage";
import { requireAdminOrManager, sanitizeErrorMessage } from "../middleware";
import { requireFeature } from "../../services/entitlements";
import { paramId } from "../../lib/req-params";
import {
  insertMarketingCampaignSchema,
  marketingCampaigns,
  insertMarketingSequenceSchema,
  insertMarketingSequenceStepSchema,
  refineCampaignAudience,
} from "@shared/schema";
import { patchSchema } from "@shared/patch-schema";
import { db } from "../../db";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { runScheduledSendTick } from "../../marketing/scheduled-send";
import { selectTransport } from "../../email/transport-selector";
import { PendingDeliveryError } from "../../marketing/pending-delivery";
import { effectiveMarketingSender, resolveMarketingRoute } from "../../email/marketing-route";

function emailDomain(addr: string): string | null {
  const at = addr.lastIndexOf("@");
  if (at < 0 || at === addr.length - 1) return null;
  return addr.slice(at + 1).trim().toLowerCase();
}

const flagGate: RequestHandler = requireFeature("marketing_os");

// Task #294 — Above this recipient count, the campaign editor shows a
// soft warning so admins double-check before sending.
//
// Task #322 — Each org now sets its own threshold via
// `orgs.marketing_large_audience_threshold` (default 1000). This
// constant is the fallback when an org has no value persisted yet,
// matching the pre-Task-322 behavior.
const DEFAULT_LARGE_AUDIENCE_THRESHOLD = 1000;

async function resolveLargeAudienceThreshold(orgId: string): Promise<number> {
  const org = await storage.getOrg(orgId);
  const v = org?.marketingLargeAudienceThreshold;
  return typeof v === "number" && v > 0 ? v : DEFAULT_LARGE_AUDIENCE_THRESHOLD;
}

async function assertBrandOwned(brandId: string, orgId: string): Promise<void> {
  const brand = await storage.getBrand(brandId, orgId);
  if (!brand) throw new Error("Invalid brand for this organization");
}

/** 409 for an item whose ACS sends are still being confirmed (PLAN §4a/§4b). */
function sendPendingDelivery(res: Response, err: unknown): boolean {
  if (!(err instanceof PendingDeliveryError)) return false;
  res.status(409).json({ code: err.code, message: err.message, pending: err.pending });
  return true;
}

function errMsg(err: unknown): string {
  return sanitizeErrorMessage(err instanceof Error ? err : new Error(String(err)));
}

const createCampaignBody = insertMarketingCampaignSchema
  .omit({ orgId: true })
  .superRefine(refineCampaignAudience);
const updateCampaignBody = patchSchema(insertMarketingCampaignSchema.omit({ orgId: true, brandId: true }))
  .superRefine(refineCampaignAudience);

/**
 * Task #234 — Validate that a referenced segment belongs to the same org
 * + brand as the campaign. Throws a Zod-style Error so the route's catch
 * surfaces a 400 with a useful message.
 */
async function assertSegmentBelongsToBrand(
  orgId: string,
  brandId: string,
  segmentId: string,
): Promise<void> {
  const segment = await storage.getSegment(segmentId, orgId);
  if (!segment) throw new Error("Segment not found");
  if (segment.brandId !== brandId) {
    throw new Error("Segment belongs to a different brand than this campaign");
  }
}

const createSequenceBody = insertMarketingSequenceSchema.omit({ orgId: true });
const updateSequenceBody = patchSchema(createSequenceBody).omit({ brandId: true });

const stepInputSchema = insertMarketingSequenceStepSchema
  .omit({ orgId: true, sequenceId: true, stepOrder: true })
  .extend({
    delayDays: z.number().int().min(0).max(365),
    subject: z.string().max(300),
    body: z.string().max(50_000),
  });
const replaceStepsBody = z.object({
  steps: z.array(stepInputSchema).max(50),
});

const enrollBody = z.object({
  prospectIds: z.array(z.string().guid()).max(1000).optional(),
  segmentId: z.string().guid().optional(),
}).refine(
  (b) => (b.prospectIds && b.prospectIds.length > 0) || !!b.segmentId,
  { message: "Provide prospectIds or segmentId" },
);

const updateEnrollmentBody = z.object({
  status: z.enum(["active", "paused", "completed", "removed"]),
});

export function registerMarketingCampaignRoutes(app: Express) {
  // ── Campaigns ────────────────────────────────────────────────────────
  app.get("/api/marketing/campaigns", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const brandId = z.string().guid().parse(req.query.brandId);
      const rows = await storage.listCampaignsByBrand(req.session.orgId!, brandId);
      return res.json(rows);
    } catch (err: unknown) {
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  // Task #264 — Live recipient-count preview for the campaign editor.
  // Returns the number of contacts a campaign would email right now,
  // given a brand + audience selection. Mirrors the same predicates
  // used at scheduled-send time so admins see a faithful preview.
  //
  // Task #294 — Also returns a `threshold` and `isLarge` flag so the
  // editor can warn admins before they send to an unusually large
  // audience (e.g. picked the wrong segment). Threshold is a constant
  // for now; can be made org-configurable later.
  app.get(
    "/api/marketing/campaigns/audience-preview",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const orgId = req.session.orgId!;
        const querySchema = z
          .object({
            brandId: z.string().guid(),
            audienceType: z.enum(["all", "segment"]),
            segmentId: z.string().guid().optional(),
          })
          .superRefine((q, ctx) => {
            if (q.audienceType === "segment" && !q.segmentId) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: "segmentId is required when audienceType is 'segment'",
                path: ["segmentId"],
              });
            }
          });
        const parsed = querySchema.parse(req.query);
        await assertBrandOwned(parsed.brandId, orgId);
        let count: number;
        if (parsed.audienceType === "segment") {
          const segment = await storage.getSegment(parsed.segmentId!, orgId);
          if (!segment) return res.status(404).json({ message: "Segment not found" });
          if (segment.brandId !== parsed.brandId) {
            return res.status(400).json({
              message: "Segment belongs to a different brand than this campaign",
            });
          }
          const filter = (segment.filter ?? {}) as { tagIds?: string[]; search?: string };
          count = await storage.countProspectsByFilter(orgId, parsed.brandId, {
            tagIds: filter.tagIds ?? [],
            search: filter.search ?? "",
          });
        } else {
          count = await storage.countProspectsByFilter(orgId, parsed.brandId, {
            tagIds: [],
            search: "",
          });
        }
        const threshold = await resolveLargeAudienceThreshold(orgId);
        return res.json({
          count,
          threshold,
          isLarge: count > threshold,
        });
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  // Delivered / opened / clicked per campaign of a brand, for the list's
  // Engagement column. Registered before `/:id` so "engagement" is not an id.
  app.get(
    "/api/marketing/campaigns/engagement",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      let brandId: string;
      try {
        brandId = z.string().guid().parse(req.query.brandId);
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
      try {
        const orgId = req.session.orgId!;
        const brand = await storage.getBrand(brandId, orgId);
        if (!brand) return res.status(404).json({ message: "Brand not found" });
        return res.json(await storage.getCampaignEngagementByBrand(orgId, brandId));
      } catch (err: unknown) {
        return res.status(500).json({ message: errMsg(err) });
      }
    },
  );

  app.get("/api/marketing/campaigns/:id", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const id = paramId(req);
      const row = await storage.getCampaign(id, req.session.orgId!);
      if (!row) return res.status(404).json({ message: "Campaign not found" });
      return res.json(row);
    } catch (err: unknown) {
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  // Per-campaign metrics tiles: success / failure / permanent_failure
  // counts plus distinct recipients. Powers the campaign-detail page.
  app.get(
    "/api/marketing/campaigns/:id/metrics",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const id = paramId(req);
        const orgId = req.session.orgId!;
        const camp = await storage.getCampaign(id, orgId);
        if (!camp) return res.status(404).json({ message: "Campaign not found" });
        const metrics = await storage.getCampaignSendMetrics(orgId, id);
        return res.json({
          campaignId: id,
          sentAt: camp.sentAt,
          ...metrics,
        });
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  app.post("/api/marketing/campaigns", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const parsed = createCampaignBody.parse(req.body);
      const orgId = req.session.orgId!;
      await assertBrandOwned(parsed.brandId, orgId);
      if (parsed.audienceType === "segment" && parsed.audienceSegmentId) {
        await assertSegmentBelongsToBrand(orgId, parsed.brandId, parsed.audienceSegmentId);
      }
      const created = await storage.createCampaign({
        ...parsed,
        orgId,
        audienceSegmentId: parsed.audienceSegmentId ?? null,
      });
      return res.status(201).json(created);
    } catch (err: unknown) {
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  app.patch("/api/marketing/campaigns/:id", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const id = paramId(req);
      const orgId = req.session.orgId!;
      const parsed = updateCampaignBody.parse(req.body);
      // Need the existing campaign to validate cross-field segment ownership
      // when only one of (audienceType, audienceSegmentId) is patched.
      const existing = await storage.getCampaign(id, orgId);
      if (!existing) return res.status(404).json({ message: "Campaign not found" });
      const nextType = parsed.audienceType ?? existing.audienceType;
      const nextSegId = parsed.audienceSegmentId !== undefined
        ? parsed.audienceSegmentId
        : existing.audienceSegmentId;
      if (nextType === "segment") {
        if (!nextSegId) {
          return res.status(400).json({
            message: "audienceSegmentId is required when audienceType is 'segment'",
          });
        }
        await assertSegmentBelongsToBrand(orgId, existing.brandId, nextSegId);
      }
      const patch: typeof parsed = { ...parsed };
      if (nextType === "all") patch.audienceSegmentId = null;
      const updated = await storage.updateCampaign(id, orgId, patch);
      if (!updated) return res.status(404).json({ message: "Campaign not found" });
      return res.json(updated);
    } catch (err: unknown) {
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  app.delete("/api/marketing/campaigns/:id", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const id = paramId(req);
      const ok = await storage.deleteCampaign(id, req.session.orgId!);
      if (!ok) return res.status(404).json({ message: "Campaign not found" });
      return res.json({ ok: true });
    } catch (err: unknown) {
      if (sendPendingDelivery(res, err)) return;
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  // ── Sprint 2p — Immediate-dispatch "Send Now" ────────────────────────
  // Validates the campaign and its audience in the request, then hands it
  // to the scheduled-send worker by setting send_at = now and kicking a
  // tick. The worker owns delivery: it persists every recipient's attempt,
  // paces Microsoft 365, re-checks unsubscribes right before each send,
  // resumes after a restart without re-mailing anyone, and stamps sent_at
  // once every recipient is settled.
  app.post(
    "/api/marketing/campaigns/:id/send-now",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      const orgId = req.session.orgId!;
      const id = paramId(req);
      try {
        const campaign = await storage.getCampaign(id, orgId);
        if (!campaign) return res.status(404).json({ message: "Campaign not found" });
        if (campaign.sentAt) {
          return res.status(409).json({ message: "Campaign has already been sent" });
        }

        const brand = await storage.getBrand(campaign.brandId, orgId);
        if (!brand) return res.status(404).json({ message: "Brand not found" });

        // Resolve effective sender. Campaign overrides win; otherwise
        // fall back to brand defaults so admins don't have to retype
        // them on every draft.
        const fromEmail = (campaign.fromEmail || brand.fromEmail || "").trim();
        if (!fromEmail) {
          return res.status(400).json({
            message: "Campaign has no from-email and brand has no default sender",
          });
        }
        if (!campaign.subject || !campaign.subject.trim()) {
          return res.status(400).json({ message: "Campaign subject is required" });
        }

        // DRIFT: Spec calls for validating the from-email against
        // `brands.sending_domain`, but the brands table has only
        // `domain` + `fromEmail`. We validate against `brands.domain`
        // when set; if not set, we fall back to the domain of
        // `brands.fromEmail`. If neither is configured, we skip the
        // check rather than 400 every send.
        const fromDomain = emailDomain(fromEmail);
        if (!fromDomain) {
          return res.status(400).json({ message: "From-email is malformed" });
        }
        const org = await storage.getOrg(orgId);
        if (!org) return res.status(404).json({ message: "Organization not found" });
        // ACS is authorized by org + exact sender (PLAN §8), which is narrower
        // than the brand-domain check; that check would reject a `news.`
        // sending subdomain, so it runs only on the connected route.
        const route = resolveMarketingRoute(
          org,
          effectiveMarketingSender(campaign.fromEmail, brand.fromEmail),
        );
        const expectedDomain =
          (brand.domain && brand.domain.trim().toLowerCase()) ||
          (brand.fromEmail ? emailDomain(brand.fromEmail) : null);
        if (route === "connected" && expectedDomain && expectedDomain !== fromDomain) {
          return res.status(400).json({
            message: `From-email domain (${fromDomain}) does not match brand domain (${expectedDomain})`,
          });
        }

        // Resolve audience. Mirrors /audience-preview semantics so the
        // count the planner saw matches what we actually mail. Paginate
        // through every page so we don't silently truncate to 500.
        const filterArg: { tagIds?: string[]; search?: string } = {};
        if (campaign.audienceType === "segment") {
          if (!campaign.audienceSegmentId) {
            return res.status(400).json({
              message: "Campaign audienceType is 'segment' but no segment is set",
            });
          }
          const segment = await storage.getSegment(campaign.audienceSegmentId, orgId);
          if (!segment) return res.status(400).json({ message: "Segment not found" });
          if (segment.brandId !== campaign.brandId) {
            return res.status(400).json({
              message: "Segment belongs to a different brand than this campaign",
            });
          }
          const segFilter = (segment.filter ?? {}) as { tagIds?: string[]; search?: string };
          filterArg.tagIds = segFilter.tagIds ?? [];
          filterArg.search = segFilter.search ?? "";
        }

        const recipients: Array<{ id: string; email: string; unsubscribeToken: string }> = [];
        const PAGE = 500;
        for (let offset = 0; ; offset += PAGE) {
          const page = await storage.listProspectsByFilter(
            orgId,
            campaign.brandId,
            filterArg,
            { limit: PAGE, offset },
          );
          for (const r of page) {
            if (r.email && !r.unsubscribedAt && !r.bouncedAt) {
              recipients.push({ id: r.id, email: r.email, unsubscribeToken: r.unsubscribeToken });
            }
          }
          if (page.length < PAGE) break;
        }

        if (recipients.length === 0) {
          return res.status(422).json({ message: "No deliverable recipients in audience" });
        }

        // Connected route only: fail now if the mailbox can't send (e.g. a disconnected Microsoft 365
        // token): the worker would leave the campaign pending forever and the
        // UI would show "Sending…" with nothing to explain why.
        if (route === "connected") await selectTransport(org);

        // Claim the campaign for the worker. The conditional update is the
        // double-click guard: a campaign already due (sent or mid-send) is
        // not claimed twice, across replicas too.
        const now = new Date();
        const claimed = await db
          .update(marketingCampaigns)
          .set({ sendAt: now, updatedAt: now })
          .where(and(
            eq(marketingCampaigns.id, id),
            eq(marketingCampaigns.orgId, orgId),
            isNull(marketingCampaigns.sentAt),
            or(isNull(marketingCampaigns.sendAt), gt(marketingCampaigns.sendAt, now)),
          ))
          .returning({ id: marketingCampaigns.id });
        if (claimed.length === 0) {
          return res.status(409).json({ message: "This campaign is already being sent" });
        }

        // Start now rather than on the next tick. If a tick is already
        // running it holds the advisory lock and this one returns at once;
        // the campaign is picked up on the following tick.
        void runScheduledSendTick().catch((e) =>
          console.error(`[marketing] send-now campaign=${id} tick failed:`, e),
        );
        return res.status(202).json({ campaignId: id, queued: recipients.length });
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  // ── Sequences ────────────────────────────────────────────────────────
  app.get("/api/marketing/sequences", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const brandId = z.string().guid().parse(req.query.brandId);
      const rows = await storage.listSequencesByBrand(req.session.orgId!, brandId);
      return res.json(rows);
    } catch (err: unknown) {
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  app.get("/api/marketing/sequences/:id", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const id = paramId(req);
      const orgId = req.session.orgId!;
      const seq = await storage.getSequence(id, orgId);
      if (!seq) return res.status(404).json({ message: "Sequence not found" });
      const steps = await storage.listSequenceSteps(id, orgId);
      return res.json({ ...seq, steps });
    } catch (err: unknown) {
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  app.post("/api/marketing/sequences", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const parsed = createSequenceBody.parse(req.body);
      const orgId = req.session.orgId!;
      await assertBrandOwned(parsed.brandId, orgId);
      const created = await storage.createSequence({ ...parsed, orgId });
      return res.status(201).json(created);
    } catch (err: unknown) {
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  app.patch("/api/marketing/sequences/:id", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const id = paramId(req);
      const orgId = req.session.orgId!;
      const parsed = updateSequenceBody.parse(req.body);
      const updated = await storage.updateSequence(id, orgId, parsed);
      if (!updated) return res.status(404).json({ message: "Sequence not found" });
      return res.json(updated);
    } catch (err: unknown) {
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  app.delete("/api/marketing/sequences/:id", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const id = paramId(req);
      const ok = await storage.deleteSequence(id, req.session.orgId!);
      if (!ok) return res.status(404).json({ message: "Sequence not found" });
      return res.json({ ok: true });
    } catch (err: unknown) {
      if (sendPendingDelivery(res, err)) return;
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  // Replace all steps for a sequence (simple atomic editor save).
  app.put("/api/marketing/sequences/:id/steps", flagGate, requireAdminOrManager, async (req: Request, res: Response) => {
    try {
      const id = paramId(req);
      const orgId = req.session.orgId!;
      const seq = await storage.getSequence(id, orgId);
      if (!seq) return res.status(404).json({ message: "Sequence not found" });
      const parsed = replaceStepsBody.parse(req.body);
      const rows = await storage.replaceSequenceSteps(id, orgId, parsed.steps);
      return res.json(rows);
    } catch (err: unknown) {
      if (sendPendingDelivery(res, err)) return;
      return res.status(400).json({ message: errMsg(err) });
    }
  });

  // ── Task #208: Sequence enrollments ────────────────────────────────
  app.get(
    "/api/marketing/sequences/:id/enrollments",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const id = paramId(req);
        const orgId = req.session.orgId!;
        const seq = await storage.getSequence(id, orgId);
        if (!seq) return res.status(404).json({ message: "Sequence not found" });
        const rows = await storage.listSequenceEnrollments(id, orgId);
        return res.json(rows);
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  // Task #293 — Live recipient-count preview for the sequence
  // enrollment dialog. Mirrors the campaigns /audience-preview pattern
  // and adds an `alreadyEnrolled` count so the planner can see how many
  // contacts will be newly enrolled (segment enrollment is idempotent).
  app.get(
    "/api/marketing/sequences/:id/enrollment-preview",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const id = paramId(req);
        const orgId = req.session.orgId!;
        const seq = await storage.getSequence(id, orgId);
        if (!seq) return res.status(404).json({ message: "Sequence not found" });
        const querySchema = z.object({ segmentId: z.string().guid() });
        const parsed = querySchema.parse(req.query);
        const seg = await storage.getSegment(parsed.segmentId, orgId);
        if (!seg) return res.status(404).json({ message: "Segment not found" });
        if (seg.brandId !== seq.brandId) {
          return res.status(400).json({
            message: "Segment belongs to a different brand than this sequence",
          });
        }
        const preview = await storage.previewSegmentSequenceEnrollment(
          orgId,
          id,
          parsed.segmentId,
        );
        return res.json(preview);
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  app.post(
    "/api/marketing/sequences/:id/enrollments",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const id = paramId(req);
        const orgId = req.session.orgId!;
        const seq = await storage.getSequence(id, orgId);
        if (!seq) return res.status(404).json({ message: "Sequence not found" });
        const parsed = enrollBody.parse(req.body);
        let result: { inserted: number; skipped: number };
        if (parsed.segmentId) {
          const seg = await storage.getSegment(parsed.segmentId, orgId);
          if (!seg) return res.status(404).json({ message: "Segment not found" });
          if (seg.brandId !== seq.brandId) {
            return res.status(400).json({ message: "Segment belongs to a different brand than this sequence" });
          }
          result = await storage.enrollSegmentInSequence(orgId, id, parsed.segmentId);
        } else if (parsed.prospectIds && parsed.prospectIds.length > 0) {
          // Sprint 2o.0 — enrollments reference marketing_prospects.
          result = await storage.enrollProspectsInSequence(
            orgId,
            id,
            seq.brandId,
            parsed.prospectIds,
          );
        } else {
          return res.status(400).json({ message: "Provide prospectIds or segmentId" });
        }
        return res.status(201).json(result);
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  app.patch(
    "/api/marketing/sequences/:id/enrollments/:enrollmentId",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const orgId = req.session.orgId!;
        const sequenceId = paramId(req);
        const enrollmentId = z.string().guid().parse(req.params.enrollmentId);
        const parsed = updateEnrollmentBody.parse(req.body);
        const updated = await storage.updateSequenceEnrollmentStatus(
          enrollmentId,
          orgId,
          sequenceId,
          parsed.status,
        );
        if (!updated) return res.status(404).json({ message: "Enrollment not found" });
        return res.json(updated);
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  // ── Task #235: Per-recipient send failures ─────────────────────────
  app.get(
    "/api/marketing/campaigns/:id/failures",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const id = paramId(req);
        const orgId = req.session.orgId!;
        const campaign = await storage.getCampaign(id, orgId);
        if (!campaign) return res.status(404).json({ message: "Campaign not found" });
        const rows = await storage.listCampaignFailedRecipients(orgId, id);
        return res.json(rows);
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  app.get(
    "/api/marketing/sequences/:id/failures",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const id = paramId(req);
        const orgId = req.session.orgId!;
        const seq = await storage.getSequence(id, orgId);
        if (!seq) return res.status(404).json({ message: "Sequence not found" });
        let stepIndex: number | undefined;
        const raw = req.query.stepIndex;
        if (typeof raw === "string" && raw.length > 0) {
          if (!/^\d+$/.test(raw)) {
            return res.status(400).json({ message: "Invalid stepIndex" });
          }
          stepIndex = Number.parseInt(raw, 10);
        }
        const rows = await storage.listSequenceFailedRecipients(orgId, id, stepIndex);
        return res.json(rows);
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  // Per-step delivered / opened / clicked counts for the sequence editor.
  app.get(
    "/api/marketing/sequences/:id/engagement",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const id = paramId(req);
        const orgId = req.session.orgId!;
        const seq = await storage.getSequence(id, orgId);
        if (!seq) return res.status(404).json({ message: "Sequence not found" });
        return res.json(await storage.getSequenceStepEngagement(orgId, id));
      } catch (err: unknown) {
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );

  app.delete(
    "/api/marketing/sequences/:id/enrollments/:enrollmentId",
    flagGate,
    requireAdminOrManager,
    async (req: Request, res: Response) => {
      try {
        const orgId = req.session.orgId!;
        const sequenceId = paramId(req);
        const enrollmentId = z.string().guid().parse(req.params.enrollmentId);
        const ok = await storage.deleteSequenceEnrollment(enrollmentId, orgId, sequenceId);
        if (!ok) return res.status(404).json({ message: "Enrollment not found" });
        return res.json({ ok: true });
      } catch (err: unknown) {
        if (sendPendingDelivery(res, err)) return;
        return res.status(400).json({ message: errMsg(err) });
      }
    },
  );
}
