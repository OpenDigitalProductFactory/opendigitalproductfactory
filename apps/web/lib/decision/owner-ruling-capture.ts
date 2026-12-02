import "server-only";
// The one write path for an owner's ruling on an escalated decision review.
//
// Two portal "Answer" controls (captureOrgDecisionOutcome for business
// decisions, BI-9677364B; captureDecisionInteraction for build decisions) and
// the coworker tool record_owner_ruling (BI-0C0B0836) all write through here.
// The user is an explicit argument, so this module must never become a
// "use server" file: a client could then name any user. Each caller
// establishes who the user is: the actions by a capability check, the tool by
// the governed execution's authenticated user after the owner approved it.
//
// Business rulings return domain errors as values; build rulings throw, as the
// build workspace has always expected.

import { randomUUID } from "crypto";

import { prisma, Prisma } from "@dpf/db";
import { upsertWikiPage, appendRevision } from "@dpf/db/wiki-store";
import { promoteStanceMaterial } from "@/lib/decision-perspective/stance-promotion";
import type { DecisionDomainClass } from "@/lib/decision-perspective/types";
import { storeWikiPage } from "@/lib/wiki/embeddings";
import { clusterDecisionReviewRowsSemantic } from "@/lib/decision/review-clustering";
import { humanCaptureOutcome } from "@/lib/decision-perspective/human-escalation";
import {
  OWNER_RULING_OPEN_SELECT,
  isOpenForOwnerRuling,
  openForOwnerRuling,
  ownerRulingOpenWriteWhere,
  ownerRulingQueueWhere,
} from "@/lib/decision-perspective/owner-ruling-queue";
import {
  buildStandingStancePage,
  validateOrgDecisionCapture,
  type OrgDecisionCaptureInput,
} from "@/lib/wiki/org-decision-capture";
import { syncWikiPageLinks } from "@/lib/wiki/page-links";
import type { DecisionGateCaptureDraft } from "@/lib/decision-perspective/capture-types";
import { isPlatformAutomationPersona } from "@/lib/govern/automation-persona-identity";
import { resolveActiveHumanPrincipalRecordIdForUser } from "@/lib/identity/principal-linking";
import { isRecord } from "@/lib/shared/coerce";
import { isDefectPreventionQuestion, NO_DEFECT_PREVENTION } from "./decision-outcome";
import { questionHash, verifyReviewDisclosure, type DisclosureRefusal } from "./review-disclosure";

export type CaptureOrgDecisionResult =
  | {
      ok: true;
      status: "captured" | "already-captured";
      /** Set when a standing stance was written. */
      standingSlug?: string;
      /** True when the standing material is gate-live in the decision's class. */
      standingPromoted?: boolean;
      /** Number of unresolved ledger occurrences closed by this one ruling. */
      resolvedCount: number;
      /**
       * Other questions the page showed as closed by this answer that did not
       * close: already answered or withdrawn, no longer open here, or no
       * longer asking the same thing (BI-713DF34D).
       */
      notClosedCount: number;
      /**
       * Set when the card's signed list was refused (expired, another
       * person's, another question's, or altered), so only the selected
       * question closed (BI-713DF34D).
       */
      disclosureRefused?: DisclosureRefusal;
      /** Non-fatal follow-on failure after the ruling itself was recorded. */
      warning?: string;
    }
  | { ok: false; error: string };

/** Thrown inside the write when the answered row is no longer open; rolls the write back. */
class OwnerRulingRaceLost extends Error {}

function captureId(prefix: "ESC" | "DEF"): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
}


type CaptureType = "escalation" | "deferral";

/** Only the portal actions pass this after their authenticated session check.
 * The coworker tool retains ordinary capture, with no direct-owner evidence. */
type CaptureSource = "user-session";

async function directPreventionOwner(
  db: Prisma.TransactionClient,
  input: {
    userId: string;
    source: CaptureSource | undefined;
    row: Pick<Prisma.DecisionInteractionGetPayload<object>, "question" | "gateKey" | "profileId" | "outcomePayload">;
    chosenOptionId: string | null;
  },
): Promise<string | undefined> {
  const { userId, source, row, chosenOptionId } = input;
  if (source !== "user-session" || chosenOptionId !== NO_DEFECT_PREVENTION
    || !isDefectPreventionQuestion(row.question)) return;

  const user = await db.user.findUnique({ where: { id: userId }, select: {
    isActive: true, email: true, automationVerificationId: true, automationProfile: true,
    automationSlot: true, automationExpiresAt: true,
  } });
  if (!user?.isActive || !user.email?.trim() || isPlatformAutomationPersona(user.email)
    || user.automationVerificationId != null || user.automationProfile != null
    || user.automationSlot != null || user.automationExpiresAt != null) return;
  const principalId = await resolveActiveHumanPrincipalRecordIdForUser(userId, db);
  if (!principalId) return;

  if (row.gateKey === "org-business") {
    const organizationId = isRecord(row.outcomePayload) ? row.outcomePayload.decisionOrganizationId : null;
    if (typeof organizationId !== "string" || !organizationId) return;
    const org = await db.organization.findUnique({
      where: { id: organizationId }, select: { topAccountablePrincipalId: true },
    });
    return org?.topAccountablePrincipalId === principalId ? principalId : undefined;
  }
  if (row.gateKey === "kernel-consult" || row.gateKey === "build-studio") {
    const profile = await db.decisionPerspectiveProfile.findUnique({
      where: { profileId: row.profileId }, select: { ownerPrincipalId: true, ownerOrganizationId: true },
    });
    if (profile?.ownerOrganizationId === null && profile.ownerPrincipalId === principalId) return principalId;
  }
}

export type BuildCaptureResult = {
  status: "captured" | "already-captured";
  captureType: CaptureType;
  captureId?: string;
};

function splitLines(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(/\r?\n|,/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function trimmed(value: string | null | undefined): string {
  return (value ?? "").trim();
}

/**
 * Record the owner's ruling on an unresolved WWWD business decision, and
 * optionally make it standing doctrine for the decision's class.
 */
export async function captureOrgDecisionOutcomeAs(
  userId: string,
  input: OrgDecisionCaptureInput,
  source?: CaptureSource,
): Promise<CaptureOrgDecisionResult> {
  const v = validateOrgDecisionCapture(input);
  if (!v.ok) {
    return { ok: false, error: v.error };
  }
  // BI-713DF34D: the other questions this answer may close are the ones the
  // server signed for this person's card on this question, nothing else.
  // No list sent verifies as empty inside the verifier, so every answer takes
  // the same path here.
  const disclosure = verifyReviewDisclosure(v.disclosure, { actor: userId, selected: v.interactionId });
  const disclosed = disclosure.ok
    ? disclosure.data.filter((question) => question.interactionId !== v.interactionId)
    : [];
  const disclosureRefused = disclosure.ok ? undefined : disclosure.reason;

  const row = await prisma.decisionInteraction.findUnique({
    where: { interactionId: v.interactionId },
    include: {
      escalationCapture: { select: { escalationId: true } },
      deferralCapture: { select: { deferralId: true } },
    },
  });

  if (!row) {
    return { ok: false, error: "Decision not found." };
  }
  if (row.buildId) {
    return { ok: false, error: "This is a build decision — answer it from the build workspace." };
  }
  const captureOutcome = humanCaptureOutcome(row);
  if (!captureOutcome) {
    return { ok: false, error: "This decision was resolved by the gate and needs no answer." };
  }
  if (row.humanOutcome !== null || row.escalationCapture || row.deferralCapture) {
    return { ok: true, status: "already-captured", resolvedCount: 0, notClosedCount: disclosed.length, disclosureRefused };
  }
  // BI-713DF34D: the owner queue's own rule (ownership, task-bound and kernel
  // exclusions, retraction) holds on write too, so a stale page or a coworker
  // proposal cannot answer a decision the queue would not offer.
  const organizationProfileIds = (
    await prisma.decisionPerspectiveProfile.findMany({ where: { kind: "organization" }, select: { profileId: true } })
  ).map((profile) => profile.profileId);
  if (!isOpenForOwnerRuling(row, organizationProfileIds)) {
    return { ok: false, error: "This decision is not open for your answer here: it was withdrawn, belongs to a task, or is not your business's to rule on. Nothing was recorded." };
  }

  // BI-6DCF772F: a structured option pick must be one of the options this gate
  // scored — otherwise chosenOptionId would never resolve against scoredOptions.
  const rawScoredOptions = (row as { scoredOptions?: unknown }).scoredOptions;
  const scoredIds = Array.isArray(rawScoredOptions)
    ? (rawScoredOptions as Array<{ id?: unknown }>)
      .map((option) => option?.id)
      .filter((id): id is string => typeof id === "string")
    : [];
  if (v.chosenOptionId && !scoredIds.includes(v.chosenOptionId)) {
    return { ok: false, error: "The chosen option is not one of this decision's options." };
  }

  const org = await prisma.organization.findFirst({ select: { id: true } });
  if (!org) {
    return { ok: false, error: "No organization is configured for this install." };
  }

  const capturedAt = new Date().toISOString();
  const rationale = v.rationale ?? v.answer;
  // BI-713DF34D: one answer closes only the other questions the owner was
  // shown with it (the verified disclosure), and of those only the ones still
  // open here, in the same profile, still worded exactly as shown, and still
  // in the same cluster as the selected row (BI-932C2A81), re-derived
  // server-side by the clustering the page ran. A row the owner never saw is
  // never closed, however closely it matches.
  const shownHash = new Map(disclosed.map((question) => [question.interactionId, question.questionHash]));
  const shown = disclosed.length === 0 ? [] : openForOwnerRuling(
    await prisma.decisionInteraction.findMany({
      where: {
        AND: [
          ownerRulingQueueWhere(organizationProfileIds, Prisma.AnyNull),
          { profileId: row.profileId },
          { interactionId: { in: [...shownHash.keys()] } },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { ...OWNER_RULING_OPEN_SELECT, id: true, interactionId: true, question: true, profileId: true, domainClass: true },
    }),
    organizationProfileIds,
  ).filter((candidate) => candidate.id !== row.id
    && questionHash(candidate.question) === shownHash.get(candidate.interactionId));
  // The selected row leads, as the representative it was on the page, so
  // each shown row is compared with it exactly as the page compared it.
  const lead = row as unknown as (typeof shown)[number];
  const { clusters } = shown.length === 0
    ? { clusters: [] }
    : await clusterDecisionReviewRowsSemantic([lead, ...shown]);
  const siblings = (clusters.find((cluster) => cluster.members.some((member) => member.id === row.id))?.members ?? [])
    .filter((member) => member.id !== row.id);
  const ownerOutcome = {
    answer: v.answer,
    rationale,
    candidateMaterial: v.makeStanding,
    resolverUserId: userId,
    capturedAt,
    clearsGate: captureOutcome === "escalate",
    sourceInteractionId: row.interactionId,
  };
  let closedCount = 0;
  try {
    await prisma.$transaction(async (tx) => {
      const directOwnerPrincipalId = captureOutcome === "escalate"
        ? await directPreventionOwner(tx, { userId, source, row, chosenOptionId: v.chosenOptionId }) : undefined;
      // BI-713DF34D: the write carries the whole open-for-owner rule and the
      // payload this answer was based on, so a row answered, withdrawn or moved
      // out of the owner's queue since it was read changes nothing. The count
      // the database returns is the receipt.
      const primary = await tx.decisionInteraction.updateMany({
        where: ownerRulingOpenWriteWhere(row, organizationProfileIds, Prisma),
        data: {
          chosenOptionId: v.chosenOptionId,
          humanOutcome: {
            ...ownerOutcome,
            ...(directOwnerPrincipalId ? { directOwnerPrincipalId } : {}),
            type: captureOutcome === "escalate" ? "escalation" : "deferral",
            chosenOptionId: v.chosenOptionId,
          },
        },
      });
      if (primary.count !== 1) throw new OwnerRulingRaceLost();
      if (captureOutcome === "escalate") {
        await tx.escalationCapture.create({
          data: {
            escalationId: captureId("ESC"),
            interactionId: row.id,
            resolverUserId: userId,
            ...(directOwnerPrincipalId ? { resolverPrincipalId: directOwnerPrincipalId } : {}),
            prompt: row.question,
            answer: v.answer,
            criteria: [],
            rationale,
            objectionsResolved: [],
            domainClass: row.domainClass,
            candidateMaterial: v.makeStanding,
          },
        });
      } else {
        await tx.deferralCapture.create({
          data: {
            deferralId: captureId("DEF"),
            interactionId: row.id,
            domain: row.domainClass,
            gapReason: v.answer,
            suggestedSourceTypes: [],
            candidateMaterial: v.makeStanding,
          },
        });
      }
      closedCount = primary.count;
      // Each sibling closes under the same rule and its own read payload; one
      // withdrawn or answered since the cluster was formed stays as it is and
      // is not counted.
      for (const sibling of siblings) {
        const closed = await tx.decisionInteraction.updateMany({
          where: ownerRulingOpenWriteWhere(sibling, organizationProfileIds, Prisma),
          data: { humanOutcome: { ...ownerOutcome, type: "clustered-owner-answer", chosenOptionId: null } },
        });
        closedCount += closed.count;
      }
    });
  } catch (err) {
    if (err instanceof OwnerRulingRaceLost) {
      return { ok: false, error: "This decision was already answered or withdrawn before your answer arrived. Nothing was recorded." };
    }
    return { ok: false, error: (err as Error).message || "Could not record the answer." };
  }

  let standingSlug: string | undefined;
  let standingPromoted: boolean | undefined;
  let warning: string | undefined;

  if (v.makeStanding) {
    const page = buildStandingStancePage({
      interactionId: row.interactionId,
      question: row.question,
      domainClass: row.domainClass as DecisionDomainClass,
      answer: v.answer,
      rationale: v.rationale,
      standingTitle: v.standingTitle,
    });

    try {
      const saved = (await upsertWikiPage(prisma, {
        organizationId: org.id,
        slug: page.slug,
        title: page.title,
        body: page.body,
        pageKind: "stance",
        status: "published",
        isKernel: false,
        abstract: page.abstract,
      })) as { id: string };

      await appendRevision(prisma, {
        pageId: saved.id,
        title: page.title,
        body: page.body,
        changeKind: "manual",
        changeSummary: `Standing answer captured from ${row.interactionId}`,
        createdById: userId,
      });
      await syncWikiPageLinks(prisma, { pageId: saved.id, organizationId: org.id, body: page.body });

      // Deliberation layer: embed so coworkers retrieve the ruling as WWWD
      // context. Best-effort — the gate-live material below is the enforcement.
      await storeWikiPage({
        pageId: saved.id,
        slug: page.slug,
        title: page.title,
        body: page.body,
        abstract: page.abstract,
        pageKind: "stance",
        status: "published",
        isKernel: false,
        kernelVersion: null,
        organizationId: org.id,
        kernelPageId: null,
      });

      const promoted = await promoteStanceMaterial({
        db: prisma,
        organizationId: org.id,
        wikiPageId: saved.id,
        slug: page.slug,
        summary: page.abstract,
        domainClasses: page.domainClasses,
        tier: "ruled",
      });

      standingSlug = page.slug;
      standingPromoted = promoted.ok;
    } catch (err) {
      // The primary disposition already committed. Report the follow-on
      // failure as a warning, not a false failure that leaves the completed
      // card on screen and invites the owner to submit the same ruling again.
      warning = `Your answer was recorded, but saving it as a standing stance failed: ${(err as Error).message}`;
    }
  }

  return {
    ok: true,
    status: "captured",
    standingSlug,
    standingPromoted,
    resolvedCount: closedCount,
    notClosedCount: disclosed.length - (closedCount - 1),
    disclosureRefused,
    warning,
  };}

/** Record the build owner's direction on an escalated or deferred WWMD build decision. */
export async function captureBuildDecisionAs(
  userId: string,
  input: DecisionGateCaptureDraft & { buildId: string },
  source?: CaptureSource,
): Promise<BuildCaptureResult> {
  const answer = trimmed(input.answer);
  if (!answer) {
    throw new Error("Owner direction is required");
  }

  const row = await prisma.decisionInteraction.findUnique({
    where: { interactionId: input.interactionId },
    include: {
      build: {
        select: {
          buildId: true,
          createdById: true,
        },
      },
      escalationCapture: {
        select: { escalationId: true },
      },
      deferralCapture: {
        select: { deferralId: true },
      },
    },
  });

  if (!row || !row.build || row.build.buildId !== input.buildId) {
    throw new Error("Decision interaction not found");
  }
  if (row.build.createdById !== userId) {
    throw new Error("Forbidden");
  }
  const captureOutcome = humanCaptureOutcome(row);
  if (!captureOutcome) {
    throw new Error("This WWMD outcome does not require capture");
  }
  if (captureOutcome !== input.outcomeType) {
    throw new Error("Capture type does not match the WWMD outcome");
  }

  if (captureOutcome === "escalate" && row.escalationCapture) {
    return {
      status: "already-captured",
      captureType: "escalation",
      captureId: row.escalationCapture.escalationId,
    };
  }
  if (captureOutcome === "defer" && row.deferralCapture) {
    return {
      status: "already-captured",
      captureType: "deferral",
      captureId: row.deferralCapture.deferralId,
    };
  }

  // BI-6DCF772F: if the human picked a structured option, it must be one of the
  // options the gate actually scored — otherwise chosenOptionId would never
  // resolve against scoredOptions and the weight-inference adapter would drop
  // the row. A malformed pick is rejected before any write.
  // scoredOptions is a Json column (DecisionOption[]); read it as unknown and
  // narrow, mirroring weight-inference-adapter.ts, so this does not depend on
  // the generated row shape.
  const rawScoredOptions = (row as { scoredOptions?: unknown }).scoredOptions;
  const scoredIds = Array.isArray(rawScoredOptions)
    ? (rawScoredOptions as Array<{ id?: unknown }>)
      .map((option) => option?.id)
      .filter((id): id is string => typeof id === "string")
    : [];
  const chosenOptionId = (input.chosenOptionId ?? "").trim() || null;
  if (chosenOptionId && !scoredIds.includes(chosenOptionId)) {
    throw new Error("Chosen option is not one of the scored options for this decision");
  }

  const capturedAt = new Date().toISOString();
  const result = await prisma.$transaction(async (tx) => {
    if (captureOutcome === "escalate") {
      const criteria = splitLines(input.criteriaText);
      const objectionsResolved = splitLines(input.objectionsResolvedText);
      const rationale = trimmed(input.rationale) || answer;
      const escalationId = captureId("ESC");
      const directOwnerPrincipalId = await directPreventionOwner(tx, { userId, source, row, chosenOptionId });

      await tx.escalationCapture.create({
        data: {
          escalationId,
          interactionId: row.id,
          resolverUserId: userId,
          ...(directOwnerPrincipalId ? { resolverPrincipalId: directOwnerPrincipalId } : {}),
          prompt: row.question,
          answer,
          criteria,
          rationale,
          objectionsResolved,
          domainClass: row.domainClass,
          candidateMaterial: input.candidateMaterial === true,
        },
      });
      await tx.decisionInteraction.update({
        where: { id: row.id },
        data: {
          chosenOptionId,
          humanOutcome: {
            type: "escalation",
            answer,
            rationale,
            criteria,
            objectionsResolved,
            candidateMaterial: input.candidateMaterial === true,
            resolverUserId: userId,
            ...(directOwnerPrincipalId ? { directOwnerPrincipalId } : {}),
            capturedAt,
            clearsGate: true,
            chosenOptionId,
          },
        },
      });
      await tx.buildActivity.create({
        data: {
          buildId: input.buildId,
          tool: "wwmd_escalation_capture",
          summary: `WWMD owner direction captured for ${row.interactionId}.`,
        },
      });

      return {
        status: "captured",
        captureType: "escalation",
        captureId: escalationId,
      } satisfies BuildCaptureResult;
    }

    const suggestedSourceTypes = splitLines(input.suggestedSourceTypesText || input.criteriaText);
    const deferralId = captureId("DEF");
    await tx.deferralCapture.create({
      data: {
        deferralId,
        interactionId: row.id,
        domain: row.domainClass,
        gapReason: answer,
        suggestedSourceTypes,
        candidateMaterial: input.candidateMaterial === true,
      },
    });
    await tx.decisionInteraction.update({
      where: { id: row.id },
      data: {
        chosenOptionId,
        humanOutcome: {
          type: "deferral",
          gapReason: answer,
          suggestedSourceTypes,
          candidateMaterial: input.candidateMaterial === true,
          resolverUserId: userId,
          capturedAt,
          clearsGate: false,
          chosenOptionId,
        },
      },
    });
    await tx.buildActivity.create({
      data: {
        buildId: input.buildId,
        tool: "wwmd_deferral_capture",
        summary: `WWMD coverage gap captured for ${row.interactionId}.`,
      },
    });

    return {
      status: "captured",
      captureType: "deferral",
      captureId: deferralId,
    } satisfies BuildCaptureResult;
  });

  return result;
}
