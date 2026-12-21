import { z } from "zod";

/**
 * Flat props for the grouped effect-approval card. Shared by the admin run workspace and the visual editor's
 * contextual agent chat; both catalogs spread the same shape instead of one importing the other's schema.
 */
export const agentEffectApprovalLabelProps = {
  requestTitle: z.string(),
  requestIdLabel: z.string(),
  requestStatusPendingLabel: z.string(),
  requestStatusPartiallyLabel: z.string(),
  requestStatusResolvedLabel: z.string(),
  requestStatusCancelledLabel: z.string(),
  requestStatusExpiredLabel: z.string(),
  effectExternalLabel: z.string(),
  effectLiveWriteLabel: z.string(),
  itemDecisionPendingLabel: z.string(),
  itemDecisionApprovedLabel: z.string(),
  itemDecisionRejectedLabel: z.string(),
  itemDecisionExpiredLabel: z.string(),
  approveAllLabel: z.string(),
  rejectAllLabel: z.string(),
  approveItemLabel: z.string(),
  rejectItemLabel: z.string(),
  approveItemAriaTemplate: z.string(),
  rejectItemAriaTemplate: z.string(),
  decidingLabel: z.string(),
  cannotDecideLabel: z.string(),
  cannotDecidePartiallyLabel: z.string(),
  requestReviewLabel: z.string(),
  requestReviewUnavailableLabel: z.string(),
  argsPreviewLabel: z.string(),
  toolCallLabel: z.string(),
  argsHashLabel: z.string(),
  targetLabel: z.string(),
  emptyLabel: z.string(),
};
