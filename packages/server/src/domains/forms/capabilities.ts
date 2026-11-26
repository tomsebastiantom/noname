import { createHash } from "node:crypto";
import { PERMISSIONS } from "@noname/auth";
import { z } from "zod";
import { ValidationError } from "../../shared/domain-error";
import type { CapabilityRegistry } from "../capabilities/registry";
import { FormEvents } from "./events";
import type { FormSubmissionsService } from "./submissions.service";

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
 */

const renderInput = z.object({
  slug: z.string().min(1).max(200),
  /** Preferred label locale; the render resolves labels once, before the browser sees them. */
  locale: z.string().max(35).optional(),
});

const submitInput = z.object({
  formId: z.string().uuid(),
  formVersion: z.number().int().min(1),
  answers: z.record(z.string(), z.unknown()),
  control: z.object({
    honeypot: z.string().max(500),
    elapsedMs: z.number().nonnegative().max(86_400_000),
    clientKey: z.string().min(1).max(200),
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
});

export function hashClientAddress(address: string | undefined, orgId: string): string | undefined {
  if (!address) return undefined;
  // Per-org salt: correlation within a tenant is possible, cross-tenant correlation is not, and the raw address is
  // never stored.
  return createHash("sha256").update(`${orgId}:${address}`).digest("hex");
}

export function registerFormCapabilities(
  registry: CapabilityRegistry,
  deps: {
    submissions: FormSubmissionsService;
    emit: (event: string, payload: unknown) => void;
  },
): void {
  registry.register("forms.render", {
    kind: "query",
    publicAccess: "publishable-key",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    handler: async (input, context) => {
      const parsed = renderInput.safeParse(input);
      if (!parsed.success) throw new ValidationError("slug", "a form slug is required");
      return deps.submissions.render(context.orgId, parsed.data.slug, parsed.data.locale);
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
      if (result.status === "submitted") {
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
}
