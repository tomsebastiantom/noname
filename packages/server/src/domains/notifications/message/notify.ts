import type {
  ContentDocumentService,
  TenantSettingsService,
} from "../../../kernel/documents/ports";
import { NotFoundError, ValidationError } from "../../../kernel/errors/domain-error";
import type { NotificationsStorage } from "../adapters/postgres";
import type { CommsContactStorage } from "../contacts";
import { normalizeEmail, normalizePhone } from "../contacts";
import type { DeliveryPlan } from "../delivery/types";
import type { DigestItem } from "../digest";
import { loadPublishedNotificationEmail, renderNotificationEmail } from "../email-template";
import { NOTIFICATION_TEMPLATE_NOT_FOUND_ENTITY } from "../errors";
import type { FatigueCap } from "../fatigue";
import { overridesInObserve, readGateMode } from "../gate-mode";
import { loadUserPreferences } from "../outbound";
import type { NotificationListPageQuery } from "../pagination";
import type { NotifyInput, SendEmailResult } from "../ports";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "../preferences";
import { applyQuietHours } from "../quiet-hours";
import type { ScheduledSendInput } from "../scheduled";
import { fatigueReason } from "../skip-reasons";
import { resolveChannels, resolveTemplateId } from "../template";
import { purposeForCategory } from "./purpose";

/**
 * `notify()` (SRV-CM-05 step 2): the composition path for "send this trigger to this person".
 *
 * It stops where delivery begins: the per-channel fan-out is `delivery/fan-out.ts`, reached through
 * the injected `deliver`, so this module does not know that email goes first or that push has a
 * device list. Read top to bottom it is the order of the decisions — template → channel set →
 * preferences → contact → render → digest → schedule → quiet hours → gate mode → fatigue cap.
 */
export interface SchedulePort {
  schedule(input: {
    orgId: string;
    deliverAt: Date;
    payload: ScheduledSendInput;
    cancellationKey?: string;
  }): Promise<{ id: string; deliverAt: Date }>;
  cancel(orgId: string, cancellationKey: string): Promise<number>;
  list?(
    orgId: string,
    page: NotificationListPageQuery,
  ): Promise<Array<{ id: string; deliverAt: Date; payload: unknown; cursorDeliverAt: string }>>;
}

export interface DigestPort {
  append(input: {
    orgId: string;
    userId: string;
    digestKey: string;
    windowMs: number;
    item: DigestItem;
  }): Promise<{ id: string; dueAt: Date }>;
}

export type NotifyDeps = {
  /** The clock, injected so quiet hours and `delayMs` are testable; production omits it. */
  now?: () => Date;
  storage: NotificationsStorage;
  content: Pick<ContentDocumentService, "findById" | "listEntriesPage" | "resolve">;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  /** RFC-COMMS-001 §4.1 — absent means the gate is off (feature flag until backfill lands). */
  contacts?: CommsContactStorage;
  /** RFC-COMMS-003 §4 — scheduling; absent means `sendAt`/`delayMs` are unsupported. */
  schedule?: SchedulePort;
  /** RFC-COMMS-003b — digest buffering; absent means `digestKey` is unsupported. */
  digest?: DigestPort;
  /** RFC-COMMS-004 §6.3 — per-person daily cap; absent means no cap. */
  fatigue?: FatigueCap;
  /** The channel fan-out, built by the domain root: `delivery/` owns where a message goes. */
  deliver: (plan: DeliveryPlan) => Promise<SendEmailResult>;
};

export function createNotifyModule(deps: NotifyDeps) {
  const { storage, content, tenantSettings } = deps;

  return {
    async notify(orgId: string, input: NotifyInput): Promise<SendEmailResult> {
      const settings = tenantSettings ? await tenantSettings.get(orgId) : null;
      const integrations = settings?.integrations as Record<string, unknown> | undefined;
      const templateId = await resolveTemplateId(tenantSettings, orgId, input.trigger);
      // An explicit channel overrides the trigger's routing (COMMS-005 §3). It does **not** bypass the gate: the four
      // channels still ask for a decision, this only changes which one the message is offered to.
      const channels = input.channel
        ? [input.channel]
        : resolveChannels(integrations, input.trigger);

      const template = await loadPublishedNotificationEmail(
        content,
        orgId,
        templateId,
        input.locale ?? "en-US",
      );
      if (!template) {
        throw new NotFoundError(NOTIFICATION_TEMPLATE_NOT_FOUND_ENTITY, templateId);
      }

      const preferences = input.userId
        ? await loadUserPreferences(storage, orgId, input.userId)
        : DEFAULT_NOTIFICATION_PREFERENCES;

      const rendered = await renderNotificationEmail(template, input.variables ?? {});

      // RFC-COMMS-001 §4.1: one contact per person per tenant, created on the first send. ZITADEL
      // stays the identity source; this row is the delivery projection.
      const contact = deps.contacts
        ? await deps.contacts.upsertContact({
            orgId,
            userId: input.userId ?? null,
            email: normalizeEmail(input.to),
            phone: normalizePhone(input.phone ?? input.variables?.phone),
            source: "send",
          })
        : null;

      const purpose = purposeForCategory(template.category);

      // RFC-COMMS-003b: buffer into a digest instead of sending. A flush groups the items and sends
      // one message; the item keeps everything the eventual send needs.
      if (input.digestKey && deps.digest && input.userId) {
        const buffered = await deps.digest.append({
          orgId,
          userId: input.userId,
          digestKey: input.digestKey,
          windowMs: input.digestWindowMs ?? 15 * 60 * 1000,
          item: {
            trigger: input.trigger,
            to: input.to,
            phone: input.phone,
            variables: input.variables,
            locale: input.locale,
          },
        });
        return { deliveryId: buffered.id, jobId: buffered.id, buffered: true };
      }

      // RFC-COMMS-003 + COMMS-005 §5.4: quiet hours apply at **send** time to every non-transactional message, not only
      // when the caller asked for a delay. A workflow `send` is an immediate send, so it is deferred here like any other;
      // a `wait` step is not a send and is never deferred. A deferred send is a `comms_scheduled` row, not a delivery: it
      // has **no delivery id until it leaves**, so a run that awaits `facts.<send>.deliveryId` would park on an id no
      // provider callback can match — the runner refuses that with a named reason instead of waiting for the timeout.
      const now = deps.now ?? (() => new Date());
      const explicit = Boolean(input.sendAt || input.delayMs);
      const requested = input.sendAt
        ? new Date(input.sendAt)
        : new Date(now().getTime() + Math.max(0, input.delayMs ?? 0));
      if (input.sendAt && Number.isNaN(requested.getTime())) {
        throw new ValidationError("sendAt", "sendAt must be an ISO timestamp");
      }
      const deliverAt = applyQuietHours({
        requestedAt: requested,
        timezone: contact?.timezone ?? null,
        transactional: template.category === "transactional",
      });
      const defer = explicit || deliverAt.getTime() > requested.getTime();
      if (defer && deps.schedule) {
        const scheduled = await deps.schedule.schedule({
          orgId,
          deliverAt,
          cancellationKey: input.cancellationKey,
          payload: {
            trigger: input.trigger,
            to: input.to,
            phone: input.phone,
            variables: input.variables,
            userId: input.userId,
            locale: input.locale,
            idempotencyKey: input.idempotencyKey,
          } satisfies ScheduledSendInput,
        });
        // `scheduled.id` is the queue row, and it is deliberately **not** reported as a delivery id (see `SendEmailResult`).
        return { jobId: scheduled.id, scheduled: true };
      }
      if (defer && !explicit) {
        // The window says "not now" and this deployment has no scheduling seam to defer into. Sending anyway would
        // break the promise quiet hours make, so the send is refused with the reason that says why — the caller (a
        // workflow run included) records `quiet_hours`, not a silence.
        return {
          deliveryId: "",
          jobId: "",
          skipped: true,
          reason: "quiet_hours",
          ...(channels[0] ? { channel: channels[0] } : {}),
        };
      }
      // RFC-COMMS-001 §6.5: `observe` records what enforce would block, then sends anyway.
      const gateMode = readGateMode(settings);

      // RFC-COMMS-004 §6.3: the per-person cap runs once per message, before any channel fans out,
      // so a message that uses email + SMS + push still counts once. Marketing only.
      if (purpose === "marketing" && contact && deps.fatigue) {
        const cap = await deps.fatigue({
          orgId,
          contactId: contact.id,
          category: purpose,
        });
        if (!cap.allowed) {
          // The cap's reason is part of the shared vocabulary, built in one place (`fatigueReason`).
          const reason = fatigueReason(cap.count, cap.limit);
          if (overridesInObserve(gateMode, "fatigued")) {
            await deps.contacts?.recordContactEvent({
              orgId,
              contactId: contact.id,
              type: "would_skip",
              reason,
            });
          } else {
            await deps.contacts?.recordContactEvent({
              orgId,
              contactId: contact.id,
              type: "skipped",
              reason,
            });
            // The cap is the gate's decision, so it returns like one: the reason travels with the answer (COMMS-005 §3).
            return {
              deliveryId: "",
              jobId: "",
              skipped: true,
              reason,
              ...(channels[0] ? { channel: channels[0] } : {}),
            };
          }
        }
      }
      // Which channels go out, in what order, and what each one recorded is `delivery/` (SRV-CM-05).
      return deps.deliver({
        orgId,
        input,
        templateId,
        template,
        rendered,
        vars: input.variables ?? {},
        channels,
        preferences,
        contact,
        purpose,
        gateMode,
      });
    },
  };
}
