import type { Queue } from "bullmq";
import type {
  ContentDocumentService,
  TenantSettingsService,
} from "../../../kernel/documents/ports";
import { NotFoundError, ValidationError } from "../../../kernel/errors/domain-error";
import type { SecretsService } from "../../secrets/ports";
import type { NotificationsStorage } from "../adapters/postgres";
import type { Admission } from "../admission";
import type { CommsContactStorage } from "../contacts";
import type { CommsJobData, CommsLane } from "../delivery/queue";
import { loadPublishedNotificationEmail, renderNotificationEmail } from "../email-template";
import { NOTIFICATION_TEMPLATE_NOT_FOUND_ENTITY } from "../errors";
import {
  applyMarketingEmailCompliance,
  buildUnsubscribeUrl,
  resolvePublicOrigin,
} from "../marketing-compliance";
import { loadUserPreferences, queueRenderedEmail } from "../outbound";
import type { SendEmailInput, SendEmailResult, SendTemplatedEmailInput } from "../ports";
import { shouldDeliverNotification } from "../preferences";
import { signUnsubscribeToken } from "../unsubscribe-token";
import { purposeForCategory } from "./purpose";

/**
 * The email enqueue paths (SRV-CM-05 step 2): a caller who already has a rendered message, and a
 * caller who names a template.
 *
 * The second is the interesting one — it is where marketing mail gets its RFC 8058 one-click
 * unsubscribe, signed per recipient, before anything reaches the queue. Composition only: the queue
 * add and the delivery row are `outbound.ts`, and what happens after the row is `delivery/`.
 */
export type TemplatedEmailDeps = {
  secrets: Pick<SecretsService, "resolveCommsCredentials">;
  storage: NotificationsStorage;
  queue: (lane: CommsLane) => Queue<CommsJobData>;
  content: Pick<ContentDocumentService, "findById" | "listEntriesPage" | "resolve">;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  /** RFC-COMMS-001 §4.1 — absent means the gate is off (feature flag until backfill lands). */
  contacts?: CommsContactStorage;
  /** RFC-COMMS-001 §5.2 — per-tenant fairness; absent in unit tests. */
  admit?: Admission;
};

export function createTemplatedEmailModule(deps: TemplatedEmailDeps) {
  const { secrets, storage, queue, content, tenantSettings } = deps;
  const queueDeps = { secrets, storage, queue, admit: deps.admit };

  return {
    async enqueueEmail(orgId: string, input: SendEmailInput): Promise<SendEmailResult> {
      return queueRenderedEmail(queueDeps, orgId, input);
    },

    async enqueueTemplatedEmail(
      orgId: string,
      input: SendTemplatedEmailInput,
    ): Promise<SendEmailResult> {
      const template = await loadPublishedNotificationEmail(
        content,
        orgId,
        input.templateId,
        input.locale ?? "en-US",
      );
      if (!template) {
        throw new NotFoundError(NOTIFICATION_TEMPLATE_NOT_FOUND_ENTITY, input.templateId);
      }

      if (input.userId) {
        const preferences = await loadUserPreferences(storage, orgId, input.userId);
        if (
          !shouldDeliverNotification({
            channel: "email",
            category: template.category,
            trigger: input.trigger,
            preferences,
          })
        ) {
          return {
            deliveryId: "",
            jobId: "",
            skipped: true,
            reason: "preference",
            channel: "email",
          };
        }
      }

      const rendered = await renderNotificationEmail(template, input.variables ?? {});

      // `to` may come from the caller, or from the contact the caller identified by user id.
      const contact =
        input.userId && deps.contacts
          ? await deps.contacts.findContactByUserId(orgId, input.userId)
          : null;
      const to = input.to ?? contact?.email ?? undefined;
      if (!to) {
        throw new ValidationError("to", "Notification email requires an address");
      }

      let emailPayload = rendered;
      let emailHeaders: Record<string, string> | undefined;
      if (template.category === "marketing") {
        const settings = tenantSettings ? await tenantSettings.get(orgId) : null;
        const origin = resolvePublicOrigin(settings?.slug ?? null);
        const prefsUrl = `${origin}/account/communication-preferences`;
        // RFC 8058: the unsubscribe URL must identify this recipient, so it is signed per contact.
        // Without a contact we fall back to the account page and drop the one-click promise.
        const recipient =
          contact ??
          (deps.contacts ? await deps.contacts.findContactByAddress(orgId, "email", to) : null);
        const unsubscribeUrl = recipient
          ? buildUnsubscribeUrl(origin, signUnsubscribeToken({ orgId, contactId: recipient.id }))
          : undefined;

        const compliant = applyMarketingEmailCompliance(rendered, {
          prefsUrl,
          ...(unsubscribeUrl ? { unsubscribeUrl } : {}),
        });
        emailPayload = {
          subject: compliant.subject,
          html: compliant.html,
          text: compliant.text,
        };
        emailHeaders = compliant.headers;
      }

      return queueRenderedEmail(queueDeps, orgId, {
        to,
        subject: emailPayload.subject,
        html: emailPayload.html,
        text: emailPayload.text,
        userId: input.userId,
        trigger: input.trigger,
        templateId: input.templateId,
        idempotencyKey: input.idempotencyKey,
        headers: emailHeaders,
        contactId: input.contactId ?? contact?.id,
        purpose: input.purpose ?? purposeForCategory(template.category),
      });
    },
  };
}
