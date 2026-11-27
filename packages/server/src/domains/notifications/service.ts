import type { Queue } from "bullmq";
import {
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../shared/domain-error";
import { broadcast, userTopic } from "../../shared/sse-manager";
import type { ContentDocumentService, TenantSettingsService } from "../documents/ports";
import type { SecretsService } from "../secrets/ports";
import type { NotificationsStorage } from "./adapters/postgres";
import { toDeliveryDTO, toDeliveryEventDTO, toInboxItemDTO } from "./adapters/postgres";
import { supportsPushPlatform } from "./adapters/push";
import { PUSH_MAX_BODY_CHARS, truncatePushText } from "./adapters/push/ports";
import type { Admission } from "./admission";
import type { CommsChannel, CommsContactStorage, ConsentPurpose } from "./contacts";
import { normalizeEmail, normalizePhone } from "./contacts";
import type { DigestItem } from "./digest";
import {
  loadPublishedNotificationEmail,
  renderChannelText,
  renderNotificationEmail,
  truncateSms,
} from "./email-template";
import type { FatigueCap } from "./fatigue";
import type { CommsGate, Deliverability as GateDecision } from "./gate";
import type { CommsGateMode } from "./gate-mode";
import { overridesInObserve, resolveGateMode } from "./gate-mode";
import {
  applyMarketingEmailCompliance,
  buildUnsubscribeUrl,
  resolvePublicOrigin,
} from "./marketing-compliance";
import {
  loadUserPreferences,
  queueRenderedEmail,
  queueRenderedPush,
  queueRenderedSms,
  resolveChannels,
  resolveTemplateId,
} from "./outbound";
import type {
  GateObserveReportDTO,
  ListDeliveriesQuery,
  NotificationCategory,
  NotificationsService,
  NotifyInput,
  SendEmailInput,
  SendEmailResult,
  SendTemplatedEmailInput,
} from "./ports";
import { DEFAULT_NOTIFICATION_PREFERENCES, shouldDeliverNotification } from "./preferences";
import { handleProviderWebhook, handleResendWebhook } from "./provider-webhooks";
import type { CommsJobData, CommsLane } from "./queue";
import { laneForPurpose } from "./queue";
import { applyQuietHours, localHourIn } from "./quiet-hours";
import type { ScheduledPayload } from "./scheduled";
import { unsubscribeByToken as applyUnsubscribeByToken } from "./unsubscribe";
import { signUnsubscribeToken } from "./unsubscribe-token";

export function createNotificationsService(deps: {
  secrets: Pick<SecretsService, "resolveCommsCredentials">;
  storage: NotificationsStorage;
  queue: (lane: CommsLane) => Queue<CommsJobData>;
  content: Pick<ContentDocumentService, "findById" | "findByType" | "resolve">;
  tenantSettings?: Pick<TenantSettingsService, "get">;
  /** RFC-COMMS-001 §4.1 — absent means the gate is off (feature flag until backfill lands). */
  contacts?: CommsContactStorage;
  /** RFC-COMMS-001 §4.4 — the single choke point. */
  gate?: CommsGate;
  /** RFC-COMMS-001 §5.2 — per-tenant fairness; absent in unit tests. */
  admit?: Admission;
  /** RFC-COMMS-003 §4 — scheduling; absent means `sendAt`/`delayMs` are unsupported. */
  schedule?: {
    schedule(input: {
      orgId: string;
      deliverAt: Date;
      payload: ScheduledPayload;
      cancellationKey?: string;
    }): Promise<{ id: string; deliverAt: Date }>;
    cancel(orgId: string, cancellationKey: string): Promise<number>;
    list?(orgId: string): Promise<Array<{ id: string; deliverAt: Date; payload: unknown }>>;
  };
  /** RFC-COMMS-003b — digest buffering; absent means `digestKey` is unsupported. */
  digest?: {
    append(input: {
      orgId: string;
      userId: string;
      digestKey: string;
      windowMs: number;
      item: DigestItem;
    }): Promise<{ id: string; dueAt: Date }>;
  };
  /** RFC-COMMS-004 §6.3 — per-person daily cap; absent means no cap. */
  fatigue?: FatigueCap;
  /** RFC-COMMS-004 §3 — the reverse index from an audience to the people to message. */
  listAudienceMembers?: (orgId: string, audienceKey: string, limit: number) => Promise<string[]>;
  /** RFC-COMMS-004 §3 — persistence for broadcasts too large to finish in one request. */
  broadcasts?: {
    create(input: {
      orgId: string;
      audienceKey: string;
      trigger: string;
      variables: Record<string, string>;
      recipients: string[];
    }): Promise<{ id: string }>;
    get(
      orgId: string,
      id: string,
    ): Promise<{
      id: string;
      status: string;
      total: number;
      sent: number;
      skipped: number;
      failed: number;
      error: string | null;
    } | null>;
    claim(
      id: string,
      batchSize: number,
    ): Promise<{
      recipients: string[];
      done: boolean;
      orgId: string;
      trigger: string;
      variables: Record<string, string>;
    } | null>;
    record(
      id: string,
      delta: { sent: number; skipped: number; failed: number },
      options?: { done?: boolean; error?: string | null },
    ): Promise<void>;
  };
  enqueueBroadcast?: (id: string) => Promise<void>;
}): NotificationsService {
  const { secrets, storage, queue, content, tenantSettings } = deps;
  const queueDeps = { secrets, storage, queue, admit: deps.admit };

  return {
    async enqueueEmail(orgId: string, input: SendEmailInput) {
      return queueRenderedEmail(queueDeps, orgId, input);
    },

    async enqueueTemplatedEmail(orgId: string, input: SendTemplatedEmailInput) {
      const template = await loadPublishedNotificationEmail(
        content,
        orgId,
        input.templateId,
        input.locale ?? "en-US",
      );
      if (!template) {
        throw new NotFoundError("Notification email template", input.templateId);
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
          return { deliveryId: "", jobId: "", skipped: true };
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

    async notify(orgId: string, input: NotifyInput) {
      const settings = tenantSettings ? await tenantSettings.get(orgId) : null;
      const integrations = settings?.integrations as Record<string, unknown> | undefined;
      const templateId = await resolveTemplateId(tenantSettings, orgId, input.trigger);
      const channels = resolveChannels(integrations, input.trigger);

      const template = await loadPublishedNotificationEmail(
        content,
        orgId,
        templateId,
        input.locale ?? "en-US",
      );
      if (!template) {
        throw new NotFoundError("Notification template", templateId);
      }

      const preferences = input.userId
        ? await loadUserPreferences(storage, orgId, input.userId)
        : DEFAULT_NOTIFICATION_PREFERENCES;

      const rendered = await renderNotificationEmail(template, input.variables ?? {});
      const vars = input.variables ?? {};
      let last: SendEmailResult = { deliveryId: "", jobId: "", skipped: true };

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

      // RFC-COMMS-003: schedule instead of sending. Quiet hours defer non-transactional mail to the
      // next window in the recipient's timezone; transactional mail ignores the window.
      if ((input.sendAt || input.delayMs) && deps.schedule) {
        const requested = input.sendAt
          ? new Date(input.sendAt)
          : new Date(Date.now() + Math.max(0, input.delayMs ?? 0));
        if (Number.isNaN(requested.getTime())) {
          throw new ValidationError("sendAt", "sendAt must be an ISO timestamp");
        }
        const deliverAt = applyQuietHours({
          requestedAt: requested,
          timezone: contact?.timezone ?? null,
          transactional: template.category === "transactional",
        });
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
          } satisfies ScheduledPayload,
        });
        return { deliveryId: scheduled.id, jobId: scheduled.id, scheduled: true };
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
          const reason = `marketing:fatigued:${cap.count}/${cap.limit}`;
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
            return { deliveryId: "", jobId: "", skipped: true };
          }
        }
      }
      const decide = (channel: CommsChannel, address?: string | null): Promise<GateDecision> =>
        deps.gate
          ? deps.gate(orgId, {
              channel,
              purpose,
              contactId: contact?.id ?? null,
              userId: input.userId ?? null,
              address: address ?? null,
            })
          : Promise.resolve({
              ok: true,
              to: address ?? "",
              contactId: contact?.id ?? null,
              sandbox: false,
            });

      /**
       * A policy skip is a normal outcome; record why so "why didn't Jane get it?" has an answer.
       * In observe mode a blocked decision is recorded as `would_skip` and the send continues —
       * except for the two reasons that are safety controls rather than policy (`test_mode_blocked`,
       * `no_address`), which still block.
       */
      const applyGateMode = async (
        channel: CommsChannel,
        decision: GateDecision,
        fallbackAddress: string | null,
      ): Promise<GateDecision> => {
        if (decision.ok || !contact || !deps.contacts) return decision;

        const reason = `${channel}:${decision.reason}`;
        if (overridesInObserve(gateMode, decision.reason) && fallbackAddress) {
          await deps.contacts.recordContactEvent({
            orgId,
            contactId: contact.id,
            type: "would_skip",
            reason,
          });
          return { ok: true, to: fallbackAddress, contactId: contact.id, sandbox: false };
        }

        await deps.contacts.recordContactEvent({
          orgId,
          contactId: contact.id,
          type: "skipped",
          reason,
        });
        return decision;
      };

      const emailDecision = await applyGateMode(
        "email",
        await decide("email", input.to),
        contact?.email ?? normalizeEmail(input.to),
      );
      if (
        channels.includes("email") &&
        emailDecision.ok &&
        shouldDeliverNotification({
          channel: "email",
          category: template.category,
          trigger: input.trigger,
          preferences,
        })
      ) {
        last = await this.enqueueTemplatedEmail(orgId, {
          to: emailDecision.to,
          templateId,
          variables: input.variables,
          userId: input.userId,
          locale: input.locale,
          trigger: input.trigger,
          idempotencyKey: input.idempotencyKey,
          contactId: contact?.id,
          purpose,
        });
      }

      const inAppDecision = await applyGateMode(
        "in_app",
        await decide("in_app", input.userId),
        input.userId ?? null,
      );
      if (
        channels.includes("in_app") &&
        input.userId &&
        inAppDecision.ok &&
        shouldDeliverNotification({
          channel: "in_app",
          category: template.category,
          trigger: input.trigger,
          preferences,
        })
      ) {
        const itemId = crypto.randomUUID();
        const inAppContent = template.channels?.in_app;
        const item = await storage.insertInboxItem({
          id: itemId,
          orgId,
          userId: input.userId,
          title: inAppContent ? renderChannelText(inAppContent.title, vars) : rendered.subject,
          body: inAppContent
            ? renderChannelText(inAppContent.body, vars)
            : (rendered.text ?? rendered.subject),
          trigger: input.trigger,
          metadata: {
            templateId,
            variables: input.variables ?? {},
            ...(inAppContent?.deepLink ? { deepLink: inAppContent.deepLink } : {}),
          },
        });
        // Published to that user's topic only. Previously this was an org-wide broadcast carrying a
        // `userId` in the payload, which an anonymous storefront stream also received.
        if (input.userId) {
          broadcast(userTopic(orgId, input.userId), {
            type: "comms.inbox",
            userId: input.userId,
            item: toInboxItemDTO(item),
          });
        }
        last = { deliveryId: itemId, jobId: itemId };
      }

      const phone = input.phone ?? input.variables?.phone;
      const smsDecision = await applyGateMode(
        "sms",
        await decide("sms", phone),
        contact?.phone ?? normalizePhone(phone),
      );
      if (
        channels.includes("sms") &&
        smsDecision.ok &&
        shouldDeliverNotification({
          channel: "sms",
          category: template.category,
          trigger: input.trigger,
          preferences,
        })
      ) {
        const smsKey = input.idempotencyKey ? `${input.idempotencyKey}:sms` : undefined;
        const smsContent = template.channels?.sms;
        last = await queueRenderedSms(queueDeps, orgId, {
          to: smsDecision.to,
          body: smsContent
            ? truncateSms(renderChannelText(smsContent.body, vars))
            : (rendered.text ?? rendered.subject),
          userId: input.userId,
          trigger: input.trigger,
          templateId,
          idempotencyKey: smsKey,
          contactId: contact?.id,
          purpose,
        });
      }

      // Push (RFC-COMMS-002 §6): one delivery per device. A platform without a transport is skipped
      // and recorded, rather than written as a delivery that can only fail.
      if (channels.includes("push") && input.userId && contact && deps.contacts) {
        const devices = await storage.listDeviceTokens(orgId, input.userId);
        const pushAllowed = shouldDeliverNotification({
          channel: "push",
          category: template.category,
          trigger: input.trigger,
          preferences,
        });

        for (const device of devices) {
          if (!pushAllowed) break;
          const decision = await applyGateMode(
            "push",
            await decide("push", device.token),
            device.token,
          );
          if (!decision.ok) continue;

          if (!supportsPushPlatform(device.platform)) {
            await deps.contacts.recordContactEvent({
              orgId,
              contactId: contact.id,
              type: "skipped",
              reason: `push:no_provider:${device.platform}`,
            });
            continue;
          }

          const pushContent = template.channels?.push;
          last = await queueRenderedPush(queueDeps, orgId, {
            token: decision.to,
            platform: device.platform,
            title: pushContent ? renderChannelText(pushContent.title, vars) : rendered.subject,
            body: pushContent
              ? renderChannelText(pushContent.body, vars)
              : truncatePushText(rendered.text ?? rendered.subject, PUSH_MAX_BODY_CHARS),
            ...(pushContent?.deepLink ? { deepLink: pushContent.deepLink } : {}),
            userId: input.userId,
            trigger: input.trigger,
            templateId,
            idempotencyKey: input.idempotencyKey,
            contactId: contact.id,
            purpose,
          });
        }
      }

      return last;
    },

    async listDeliveries(orgId: string, query?: ListDeliveriesQuery) {
      const rows = await storage.listDeliveries(orgId, query);
      if (!query?.includeEvents) {
        return rows.map((row) => toDeliveryDTO(row));
      }

      const deliveryIds = rows.map((row) => row.id);
      const eventRows = await storage.listDeliveryEventsForDeliveries(deliveryIds);
      const eventsByDelivery = new Map<string, ReturnType<typeof toDeliveryEventDTO>[]>();
      for (const eventRow of eventRows) {
        const dto = toDeliveryEventDTO(eventRow);
        const list = eventsByDelivery.get(eventRow.deliveryId) ?? [];
        list.push(dto);
        eventsByDelivery.set(eventRow.deliveryId, list);
      }

      return rows.map((row) => toDeliveryDTO(row, eventsByDelivery.get(row.id) ?? []));
    },

    async handleProviderWebhook(
      provider: string,
      rawBody: string,
      headers: Record<string, string | undefined>,
      options?: { webhookUrl?: string },
    ) {
      return handleProviderWebhook(storage, provider, rawBody, headers, options);
    },

    async handleResendWebhook(rawBody, headers) {
      return handleResendWebhook(storage, rawBody, headers);
    },

    async retryDelivery(orgId: string, deliveryId: string) {
      const row = await storage.findDelivery(orgId, deliveryId);
      if (!row) {
        throw new NotFoundError("Delivery", deliveryId);
      }
      if (row.status !== "failed") {
        throw new ConflictError(`Delivery is not failed: ${row.status}`);
      }
      if (row.channel === "sms") {
        if (!row.bodyText) {
          throw new ConflictError("SMS delivery has no stored body to retry");
        }
      } else if (!row.bodyHtml || !row.subject) {
        throw new ConflictError("Delivery has no stored content to retry");
      }

      await storage.updateDelivery(deliveryId, {
        status: "queued",
        error: null,
        attemptCount: 0,
      });

      // Retry returns to the lane the message belongs to, not to a default queue.
      const job = await queue(laneForPurpose(row.purpose)).add("send", {
        deliveryId: row.id,
        orgId,
      });

      return { deliveryId: row.id, jobId: job.id ?? row.id };
    },

    async listInbox(orgId, userId, query) {
      const rows = await storage.listInboxItems(orgId, userId, query);
      return rows.map(toInboxItemDTO);
    },

    async markInboxRead(orgId, userId, itemId) {
      const row = await storage.markInboxRead(orgId, userId, itemId);
      return row ? toInboxItemDTO(row) : null;
    },

    countUnreadInbox(orgId, userId) {
      return storage.countUnreadInboxItems(orgId, userId);
    },

    markAllInboxRead(orgId, userId) {
      return storage.markAllInboxRead(orgId, userId);
    },

    /**
     * "Message everyone in this audience" (RFC-COMMS-004 §3). One notify per member, each with its
     * own idempotency key, so a retried broadcast cannot double-send and a failure on one person
     * does not stop the rest. The counts are the answer the operator needs; the rows are the detail.
     */
    async broadcast(orgId, input) {
      if (!deps.listAudienceMembers) {
        throw new ServiceUnavailableError("Audiences are not available in this deployment");
      }
      const limit = Math.min(Math.max(input.limit ?? 500, 1), 50_000);
      const userIds = await deps.listAudienceMembers(orgId, input.audienceKey, limit);

      // Small enough to finish in the request: answer with the real counts.
      if (userIds.length <= SYNC_BROADCAST_LIMIT || !deps.broadcasts || !deps.enqueueBroadcast) {
        const broadcastId = crypto.randomUUID();
        let sent = 0;
        let skipped = 0;
        let failed = 0;

        for (const userId of userIds) {
          const outcome = await deliverBroadcastRecipient(
            { storage, notify: this.notify.bind(this) },
            broadcastId,
            { orgId, userId, trigger: input.trigger, variables: input.variables ?? {} },
          );
          if (outcome === "sent") sent += 1;
          else if (outcome === "skipped") skipped += 1;
          else failed += 1;
        }

        return {
          broadcastId,
          recipients: userIds.length,
          sent,
          skipped,
          failed,
          status: "done" as const,
        };
      }

      // Too big for one request: snapshot the members, queue it, tell the operator it is running.
      const row = await deps.broadcasts.create({
        orgId,
        audienceKey: input.audienceKey,
        trigger: input.trigger,
        variables: input.variables ?? {},
        recipients: userIds,
      });
      await deps.enqueueBroadcast(row.id);
      return {
        broadcastId: row.id,
        recipients: userIds.length,
        sent: 0,
        skipped: 0,
        failed: 0,
        status: "queued" as const,
      };
    },

    async getBroadcastStatus(orgId, id) {
      if (!deps.broadcasts) return null;
      const row = await deps.broadcasts.get(orgId, id);
      return row
        ? {
            id: row.id,
            status: row.status,
            total: row.total,
            sent: row.sent,
            skipped: row.skipped,
            failed: row.failed,
            error: row.error,
          }
        : null;
    },

    /** One batch of a queued broadcast; the worker calls this until `done`. */
    async runBroadcastBatch(id, batchSize = SYNC_BROADCAST_LIMIT) {
      if (!deps.broadcasts) return null;
      const claimed = await deps.broadcasts.claim(id, batchSize);
      if (!claimed) return null;

      let sent = 0;
      let skipped = 0;
      let failed = 0;
      for (const userId of claimed.recipients) {
        const outcome = await deliverBroadcastRecipient(
          { storage, notify: this.notify.bind(this) },
          id,
          {
            orgId: claimed.orgId,
            userId,
            trigger: claimed.trigger,
            variables: claimed.variables,
          },
        );
        if (outcome === "sent") sent += 1;
        else if (outcome === "skipped") skipped += 1;
        else failed += 1;
      }

      await deps.broadcasts.record(id, { sent, skipped, failed }, { done: claimed.done });
      return { done: claimed.done, sent, skipped, failed };
    },

    /** People page (RFC-COMMS-001 §4.6): the row answers "can we reach them, and are we allowed?" */
    async listContacts(orgId, query) {
      const rows = await storage.listContacts(orgId, query?.limit ?? 50);
      return Promise.all(
        rows.map(async (contact) => ({
          id: contact.id,
          userId: contact.userId,
          email: contact.email,
          phone: contact.phone,
          locale: contact.locale,
          marketingConsent: await storage.getConsentState(orgId, contact.id, "marketing"),
          emailSuppressed: contact.email
            ? await storage.isSuppressed(orgId, "email", contact.email)
            : false,
          phoneSuppressed: contact.phone
            ? await storage.isSuppressed(orgId, "sms", contact.phone)
            : false,
          createdAt: contact.createdAt,
        })),
      );
    },

    /** "Why can't I send to this person?" — the gate's answer, not a second opinion. */
    async explainContact(orgId, contactId, query) {
      if (!deps.gate) {
        return {
          ok: true,
          reason: null,
          channel: query.channel,
          purpose: query.purpose,
        };
      }
      const decision = await deps.gate(orgId, {
        channel: query.channel,
        purpose: query.purpose,
        contactId,
      });
      return {
        ok: decision.ok,
        reason: decision.ok ? null : decision.reason,
        channel: query.channel,
        purpose: query.purpose,
      };
    },

    /** Observe-mode rollout report: what enforce would have blocked, by reason. */
    async observeReport(orgId): Promise<GateObserveReportDTO> {
      const settings = tenantSettings ? await tenantSettings.get(orgId) : null;
      const mode = readGateMode(settings);
      const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const wouldSkip = await storage.countContactEvents(orgId, "would_skip", since);
      return {
        mode,
        since: since.toISOString(),
        wouldSkip: wouldSkip.sort((a, b) => b.count - a.count),
      };
    },

    /** Operator action: withdraw marketing consent. Transactional and service mail keep flowing. */
    async withdrawMarketingConsent(orgId, contactId) {
      const contact = await storage.findContactById(orgId, contactId);
      if (!contact) {
        throw new NotFoundError("Contact", contactId);
      }
      await storage.appendConsent({
        orgId,
        contactId,
        purpose: "marketing",
        state: "withdrawn",
        textVersion: "operator",
        source: "operator",
      });
      await storage.recordContactEvent({
        orgId,
        contactId,
        type: "consent_withdrawn",
        reason: "operator",
      });
      return { ok: true as const, contactId };
    },

    /** Soft delete: the address is nulled, the id and its history stay for the audit trail. */
    async deleteContact(orgId, contactId) {
      const contact = await storage.findContactById(orgId, contactId);
      if (!contact) {
        throw new NotFoundError("Contact", contactId);
      }
      await storage.softDeleteContact(orgId, contactId);
      await storage.recordContactEvent({ orgId, contactId, type: "deleted", reason: "operator" });
      return { ok: true as const, contactId };
    },

    /** Device registration (RFC-COMMS-002 §4). Idempotent; a token moves to whichever user last claimed it. */
    async registerDevice(orgId, userId, input) {
      const row = await storage.upsertDeviceToken({
        orgId,
        userId,
        platform: input.platform,
        token: input.token,
      });
      return { id: row.id, platform: row.platform, token: row.token };
    },

    removeDevice(orgId, userId, deviceId) {
      return storage.deleteDeviceToken(orgId, userId, deviceId);
    },

    /** Guest timezone capture (RFC-COMMS-003 quiet hours): no account, discovered at checkout. */
    async rememberContactTimeZone(orgId, input) {
      if (!deps.contacts) {
        throw new ServiceUnavailableError("Contacts are not available in this deployment");
      }
      const timezone = input.timezone.trim();
      if (!timezone || localHourIn(timezone, new Date()) === null) {
        throw new ValidationError("timezone", "timezone must be an IANA zone name");
      }
      const email = normalizeEmail(input.email);
      if (!email) {
        throw new ValidationError("email", "a valid email address is required");
      }
      await deps.contacts.upsertContact({ orgId, email, timezone, source: "storefront" });
      return { ok: true as const };
    },

    /** RFC 8058: the public, login-free unsubscribe the email header points at. */
    unsubscribeByToken(token) {
      return applyUnsubscribeByToken(storage, token);
    },

    /** Operator actions for scheduled sends (RFC-COMMS-003 §4). */
    async cancelScheduled(orgId, cancellationKey) {
      if (!deps.schedule) return 0;
      return deps.schedule.cancel(orgId, cancellationKey);
    },

    async listScheduled(orgId) {
      if (!deps.schedule?.list) return [];
      const rows = await deps.schedule.list(orgId);
      return rows.map((row) => ({
        id: row.id,
        deliverAt: row.deliverAt.toISOString(),
        payload: row.payload,
      }));
    },

    async getPreferences(orgId, userId) {
      const row = await storage.getPreferences(orgId, userId);
      const contact = deps.contacts ? await deps.contacts.findContactByUserId(orgId, userId) : null;
      return { ...row.preferences, timezone: contact?.timezone ?? null };
    },

    async updatePreferences(orgId, userId, patch) {
      const { timezone, ...preferencesPatch } = patch;

      if (timezone !== undefined && deps.contacts) {
        if (timezone !== null && localHourIn(timezone, new Date()) === null) {
          throw new ValidationError("timezone", "timezone must be an IANA zone name");
        }
        const contact = await deps.contacts.upsertContact({
          orgId,
          userId,
          source: "preferences",
        });
        await deps.contacts.updateContactTimeZone(orgId, contact.id, timezone);
      }

      const row = await storage.upsertPreferences(orgId, userId, preferencesPatch);
      const contact = deps.contacts ? await deps.contacts.findContactByUserId(orgId, userId) : null;
      return { ...row.preferences, timezone: contact?.timezone ?? null };
    },
  };
}

/**
 * Template category → consent purpose. They are the same idea with different names: a receipt is
 * `transactional`, an invoice reminder is `service`, an offer is `marketing`.
 */
function purposeForCategory(category: NotificationCategory): ConsentPurpose {
  if (category === "marketing") return "marketing";
  if (category === "operational") return "service";
  return "transactional";
}

/** Tenant setting wins; `COMMS_GATE_MODE` is the platform default; enforce is the fallback. */
function readGateMode(settings: { integrations?: unknown } | null): CommsGateMode {
  const integrations = settings?.integrations;
  if (!integrations || typeof integrations !== "object") return resolveGateMode(undefined);
  const comms = (integrations as Record<string, unknown>).comms;
  if (!comms || typeof comms !== "object") return resolveGateMode(undefined);
  return resolveGateMode((comms as Record<string, unknown>).gateMode);
}

/** A broadcast stops being synchronous above this many recipients. */
export const SYNC_BROADCAST_LIMIT = 200;

/**
 * One recipient of one broadcast. Idempotency is per (broadcast, person), so a worker crash that
 * re-processes the current batch cannot double-send; a person with no address is `skipped`, and one
 * failure is not allowed to abandon the rest.
 */
async function deliverBroadcastRecipient(
  deps: {
    storage: NotificationsStorage;
    notify: (orgId: string, input: NotifyInput) => Promise<SendEmailResult>;
  },
  broadcastId: string,
  input: { orgId: string; userId: string; trigger: string; variables: Record<string, string> },
): Promise<"sent" | "skipped" | "failed"> {
  const contact = await deps.storage.findContactByUserId(input.orgId, input.userId);
  if (!contact || (!contact.email && !contact.phone)) return "skipped";

  try {
    const result = await deps.notify(input.orgId, {
      trigger: input.trigger,
      to: contact.email ?? "",
      phone: contact.phone ?? undefined,
      userId: input.userId,
      variables: input.variables,
      idempotencyKey: `broadcast:${broadcastId}:${input.userId}`,
    });
    return result.skipped ? "skipped" : "sent";
  } catch {
    return "failed";
  }
}
