import { PERMISSIONS } from "@noname/auth";
import { z } from "zod";
import { ValidationError } from "../../kernel/errors/domain-error";
import type { CapabilityRegistry } from "../capabilities";
import { hashClientAddress } from "./client-address";
import type { FormConsentService } from "./confirm";
import { FormEvents } from "./events";
import type { FormSubmissionsService } from "./submissions.service";
import type { FormUploadsService } from "./uploads";

/**
 * The public capabilities the capture features add (RFC-FORM-003 §3.2, §3.5, §5.2) and the one operator query.
 *
 * Every anonymous one is `publicAccess: "publishable-key"` — the same admission the base's `forms.render` and
 * `forms.submit` use, so a visitor reaches them through the edge-verified key and nothing else. They are registered
 * here rather than in `capabilities.ts` because they are a different concern (bytes, consent, abandoned rows) and
 * the base file is the submit path's contract.
 *
 * `forms.upload.ticket` is a command and therefore needs an `Idempotency-Key`: minting the same ticket twice must not
 * create two objects. The browser uses its `clientKey` + a per-file nonce.
 */

const ticketInput = z.object({
  formId: z.string().uuid(),
  formVersion: z.number().int().min(1),
  fieldKey: z.string().min(1).max(64),
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(3).max(120),
  bytes: z.number().int().positive(),
  /** The browser computes this with WebCrypto; the PUT signs it and the bucket refuses a body that differs. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  clientKey: z.string().max(200).optional(),
});

const partialInput = z.object({
  formId: z.string().uuid(),
  formVersion: z.number().int().min(1),
  answers: z.record(z.string(), z.unknown()),
  control: z.object({ clientKey: z.string().min(1).max(200) }),
  step: z.number().int().min(0).max(200).optional(),
  meta: z
    .object({
      page: z.string().max(500).optional(),
      locale: z.string().max(35).optional(),
      sessionId: z.string().max(200).optional(),
    })
    .optional(),
  /** The password gate's access token (RFC-FORM-003 §5.3): a gated form accepts no partial without it. */
  accessToken: z.string().max(4000).optional(),
});

const resumeQuery = z.object({ token: z.string().min(10).max(4000) });

const resumeRequest = z.object({
  formId: z.string().uuid(),
  clientKey: z.string().min(1).max(200),
});

const confirmInput = z.object({ token: z.string().min(10).max(4000) });

const optoutInput = z.object({
  token: z.string().min(10).max(4000),
  /** `all` writes the withdrawal **and** the suppression; `marketing` withdraws only (RFC-FORM-003 §3.5). */
  scope: z.enum(["marketing", "all"]),
});

const downloadInput = z
  .object({
    assetKey: z.string().min(1).max(500).optional(),
    assetId: z.string().min(1).max(200).optional(),
    ttlSeconds: z.number().int().min(30).max(900).optional(),
  })
  .refine((value) => value.assetKey !== undefined || value.assetId !== undefined, {
    message: "an asset key or asset id is required",
  });

/** Parse or throw a `ValidationError` that names the offending field (the shape `capabilities.ts` already uses). */
function parseInput<T>(result: z.ZodSafeParseResult<T>, label: string): T {
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new ValidationError(issue?.path.join(".") || label, issue?.message ?? `invalid ${label}`);
  }
  return result.data;
}

export interface FormCaptureCapabilityDeps {
  submissions: FormSubmissionsService;
  uploads?: FormUploadsService;
  consent?: FormConsentService;
  emit: (event: string, payload: unknown) => void;
}

export function registerFormCaptureCapabilities(
  registry: CapabilityRegistry,
  deps: FormCaptureCapabilityDeps,
): void {
  registry.register("forms.upload.ticket", {
    kind: "command",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      if (!deps.uploads) {
        throw new ValidationError(
          "upload",
          "this deployment cannot accept uploads — the file fields are unavailable",
        );
      }
      const parsed = parseInput(ticketInput.safeParse(input), "upload ticket");
      return deps.uploads.mint(context.orgId, parsed, {
        ipHash: hashClientAddress(context.clientAddress, context.orgId),
      });
    },
  });

  registry.register("forms.partial", {
    kind: "command",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      const parsed = parseInput(partialInput.safeParse(input), "partial");
      const { accessToken, ...partial } = parsed;
      return deps.submissions.savePartial(context.orgId, {
        ...partial,
        ...(accessToken === undefined ? {} : { access: accessToken }),
      });
    },
  });

  registry.register("forms.resume", {
    kind: "query",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      const parsed = parseInput(resumeQuery.safeParse(input), "resume");
      return deps.submissions.resume(context.orgId, parsed.token);
    },
  });

  registry.register("forms.resume.request", {
    kind: "command",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      if (!deps.consent) {
        throw new ValidationError("resume", "this deployment cannot send resume links");
      }
      const parsed = parseInput(resumeRequest.safeParse(input), "resume request");
      return deps.consent.requestResume(context.orgId, parsed);
    },
  });

  registry.register("forms.confirm", {
    kind: "command",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      if (!deps.consent)
        throw new ValidationError("confirm", "this deployment cannot confirm consent");
      const parsed = parseInput(confirmInput.safeParse(input), "confirm");
      const result = await deps.consent.confirm(context.orgId, parsed.token);
      if (!result.alreadyConfirmed) {
        deps.emit(FormEvents.CONFIRMED, {
          orgId: context.orgId,
          submissionId: result.submissionId,
          contactConfirmed: result.contactConfirmed,
        });
      }
      return result;
    },
  });

  registry.register("forms.optout", {
    kind: "command",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      if (!deps.consent)
        throw new ValidationError("optout", "this deployment cannot record opt-outs");
      const parsed = parseInput(optoutInput.safeParse(input), "optout");
      const result = await deps.consent.optout(context.orgId, parsed);
      deps.emit(FormEvents.OPTED_OUT, {
        orgId: context.orgId,
        submissionId: result.submissionId,
        scope: parsed.scope,
        withdrawn: result.withdrawn,
        suppressed: result.suppressed,
      });
      return result;
    },
  });

  // Operator-only: the signed URL for a respondent's uploaded file. A visitor never gets one — the thank-you page
  // must not link the raw asset (RFC-FORM-003 §3.2 rule 4).
  registry.register("forms.upload.download", {
    kind: "query",
    permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    handler: async (input, context) => {
      if (!deps.uploads) {
        throw new ValidationError("upload", "this deployment cannot sign upload downloads");
      }
      const parsed = parseInput(downloadInput.safeParse(input), "upload download");
      return deps.uploads.signedDownload(
        context.orgId,
        {
          ...(parsed.assetKey === undefined ? {} : { assetKey: parsed.assetKey }),
          ...(parsed.assetId === undefined ? {} : { assetId: parsed.assetId }),
        },
        parsed.ttlSeconds,
      );
    },
  });

  // Operator-only: the tenant's stored bytes against the cap — the visible half of the quota (§3.2 "the operator
  // sees usage in the forms admin before it is a surprise").
  registry.register("forms.upload.usage", {
    kind: "query",
    permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    handler: async (_input, context) => {
      if (!deps.uploads) {
        throw new ValidationError("upload", "this deployment has no upload storage to meter");
      }
      return deps.uploads.usage(context.orgId);
    },
  });
}
