import { PERMISSIONS } from "@noname/auth";
import { z } from "zod";
import { ValidationError } from "../../kernel/errors/domain-error";
import type { CapabilityRegistry } from "../capabilities";
import { registerFormCaptureCapabilities } from "./capture-capabilities";
import { hashClientAddress } from "./client-address";
import type { FormConsentService } from "./confirm";
import { FormEvents } from "./events";
import type { FormSubmissionsService } from "./submissions.service";
import type { FormUploadsService } from "./uploads";

/**
 * The public form capabilities.
 *
 * Both are `publicAccess: "publishable-key"`: the edge already admits `POST /api/capabilities/*` without a JWT, and
 * the origin verifies the key against the edge-resolved org. A signed-in visitor hits the same handler through the
 * permission branch, so `permission` is declared too — otherwise an authenticated caller would be refused for lack of
 * any permission on the descriptor.
 *
 * `forms.submit` is a command: the capability route requires `Idempotency-Key`, and the client sends its semantic
 * `clientKey` as that value, so a re-rendered form cannot create a second row.
 *
 * The capture capabilities (upload ticket, partial, resume, confirm, opt-out, signed download) live in
 * `capture-capabilities.ts` and are registered from here, so composition keeps one call site.
 */

export { hashClientAddress };

const renderInput = z.object({
  slug: z.string().min(1).max(200),
  /** Preferred label locale; the render resolves labels once, before the browser sees them. */
  locale: z.string().max(35).optional(),
  /**
   * The password gate's access token (RFC-FORM-003 §5.3). The capability transport deliberately exposes no cookie jar
   * (`CapabilityContext` is org/actor/request/idempotency/address), so the token the unlock route both sets as a
   * cookie and returns travels here; the server verifies the claim, never the cookie name.
   */
  accessToken: z.string().max(4000).optional(),
});

const submitInput = z.object({
  formId: z.string().uuid(),
  formVersion: z.number().int().min(1),
  answers: z.record(z.string(), z.unknown()),
  control: z.object({
    honeypot: z.string().max(500),
    elapsedMs: z.number().nonnegative().max(86_400_000),
    clientKey: z.string().min(1).max(200),
    /** The captcha widget's token, when the form turned one on (RFC-FORM-003 §4). */
    captchaToken: z.string().max(4000).optional(),
  }),
  meta: z
    .object({
      page: z.string().max(500).optional(),
      locale: z.string().max(35).optional(),
      referrer: z.string().max(1000).optional(),
      utm: z.record(z.string(), z.string().max(200)).optional(),
      sessionId: z.string().max(200).optional(),
      userAgent: z.string().max(500).optional(),
    })
    .optional(),
  /** The password gate's access token (§5.3); a gated form refuses the submit without it. */
  accessToken: z.string().max(4000).optional(),
});

export function registerFormCapabilities(
  registry: CapabilityRegistry,
  deps: {
    submissions: FormSubmissionsService;
    emit: (event: string, payload: unknown) => void;
    /** Capture features (RFC-FORM-003). Absent in a composition that has not wired them; their capabilities then
     * refuse with a named validation error instead of silently accepting. */
    uploads?: FormUploadsService;
    consent?: FormConsentService;
  },
): void {
  registry.register("forms.render", {
    kind: "query",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      const parsed = renderInput.safeParse(input);
      if (!parsed.success) throw new ValidationError("slug", "a form slug is required");
      return deps.submissions.render(
        context.orgId,
        parsed.data.slug,
        parsed.data.locale,
        parsed.data.accessToken,
      );
    },
  });

  registry.register("forms.submit", {
    kind: "command",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      const parsed = submitInput.safeParse(input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new ValidationError(
          issue?.path.join(".") || "input",
          issue?.message ?? "invalid submission",
        );
      }
      const payload = parsed.data;
      const result = await deps.submissions.submit(
        context.orgId,
        {
          formId: payload.formId,
          formVersion: payload.formVersion,
          answers: payload.answers,
          control: payload.control,
          ...(payload.accessToken === undefined ? {} : { access: payload.accessToken }),
          meta: {
            ...payload.meta,
            userAgentHash: payload.meta?.userAgent
              ? hashClientAddress(payload.meta.userAgent, context.orgId)
              : undefined,
          },
        },
        {
          idempotencyKey: context.idempotencyKey,
          ipHash: hashClientAddress(context.clientAddress, context.orgId),
        },
      );
      // A row that exists is the event, including one awaiting payment: the operator's alert and the confirmation
      // mail are about the respondent, not about the money. The settlement has its own event.
      if (result.status === "submitted" || result.status === "awaiting_payment") {
        deps.emit(FormEvents.SUBMITTED, {
          orgId: context.orgId,
          formId: payload.formId,
          formVersion: payload.formVersion,
          submissionId: result.submissionId,
          subjectUserId: context.actorId,
          clientKey: payload.control.clientKey,
        });
      }
      return result;
    },
  });

  registerFormCaptureCapabilities(registry, {
    submissions: deps.submissions,
    ...(deps.uploads === undefined ? {} : { uploads: deps.uploads }),
    ...(deps.consent === undefined ? {} : { consent: deps.consent }),
    emit: deps.emit,
  });
}
