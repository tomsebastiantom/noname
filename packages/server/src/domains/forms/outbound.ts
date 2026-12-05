import { identifyingAnswer } from "@noname/documents";
import type { EventSubscriber } from "../../kernel/runtime/event-bus";
import type { NotifyInput } from "../notifications/ports";
import type { WebhooksService } from "../webhooks/ports";
import { FORM_SUBMITTED_ACTIVITY_TYPE, FORM_SUBMITTED_ACTIVITY_VERSION } from "./activity";
import type { FormConsentService } from "./confirm";
import { FormEvents } from "./events";
import type { FormsService } from "./ports";
import type { FormSubmissionsService } from "./submissions.service";

/**
 * Form fan-out — the "one submission, four effects" moment.
 *
 * The submission row is already committed before any subscriber runs: a failed email is a retry, a lost submission is
 * a lost customer. Each effect is isolated, so one provider being down cannot skip the others.
 *
 * The event payload carries ids only. Anything that needs answers (the confirmation email, the webhook body) loads
 * the row here, which also means the bus never broadcasts a respondent's address to every replica's logs.
 */
export function registerFormOutboundRouter(deps: {
  subscribe: EventSubscriber;
  submissions: FormSubmissionsService;
  forms: FormsService;
  notify: (orgId: string, input: NotifyInput) => Promise<unknown>;
  /** Double opt-in (RFC-FORM-003 §3.5): mints the signed link and records that it was sent. */
  consent?: FormConsentService;
  webhooks?: Pick<WebhooksService, "deliverOutbound">;
  audiences?: {
    processActivity(activity: {
      orgId: string;
      activityId: string;
      type: string;
      version: number;
      subjectUserId?: string | null;
      occurredAt: Date;
      facts: Record<string, unknown>;
    }): Promise<unknown>;
  };
  onError?: (effect: string, error: unknown) => void;
}): void {
  const report = (effect: string, error: unknown) => {
    if (deps.onError) deps.onError(effect, error);
    else console.error(`[forms] ${effect} failed`, error);
  };

  deps.subscribe(FormEvents.SUBMITTED, async (rawPayload) => {
    const payload = rawPayload as {
      orgId?: string;
      formId?: string;
      formVersion?: number;
      submissionId?: string;
      subjectUserId?: string;
    };
    if (!payload.orgId || !payload.formId || !payload.submissionId) return;

    const row = await deps.submissions.get(payload.orgId, payload.submissionId);
    if (!row) return;

    const version = payload.formVersion ?? row.formVersion;
    const snapshot = await deps.forms.resolveVersion(payload.orgId, payload.formId, version);
    const definition = snapshot?.definition;
    const answer = definition ? identifyingAnswer(definition, row.data) : {};
    // Consent is only *granted* when the form does not ask for a confirmation, or the confirmation came back
    // (RFC-FORM-003 §3.5). Reporting `true` from the mere presence of `consent_version` would tell audiences and
    // webhooks that a double-opt-in respondent is marketing-eligible before they ever clicked.
    const consentGranted =
      Boolean(row.consentVersion) &&
      (definition?.settings?.doubleOptIn !== true || row.confirmedAt !== null);

    // 1. Webhook parity — the escape hatch for tenants who already live in Zapier/HubSpot.
    if (deps.webhooks) {
      try {
        await deps.webhooks.deliverOutbound(payload.orgId, FormEvents.SUBMITTED, {
          submissionId: row.id,
          formId: payload.formId,
          formVersion: version,
          status: row.status,
          consentVersion: row.consentVersion,
          submittedAt: row.createdAt.toISOString(),
          data: row.data,
        });
      } catch (error) {
        report("webhook", error);
      }
    }

    // 2. The respondent's confirmation, when the form asks for one.
    //
    // Double opt-in (RFC-FORM-003 §3.5) supersedes the plain confirmation trigger: the mail must carry a signed
    // token or "confirmed" is a label over a column. Without the consent service wired, the plain trigger still
    // runs — a confirmation mail that arrives is better than none, and the eligibility flag simply stays null.
    const doubleOptIn = definition?.settings?.doubleOptIn === true;
    if (doubleOptIn && deps.consent && definition) {
      try {
        await deps.consent.sendConfirmation(payload.orgId, row.id, definition);
      } catch (error) {
        report("double-opt-in", error);
      }
    } else {
      const trigger = definition?.settings?.confirmationTrigger?.trim();
      if (trigger && answer.email) {
        try {
          await deps.notify(payload.orgId, {
            trigger,
            to: answer.email,
            locale: typeof row.meta.locale === "string" ? row.meta.locale : undefined,
            variables: { form_title: definition?.title ?? "", name: String(row.data.name ?? "") },
            idempotencyKey: `form:${row.id}:confirm`,
          });
        } catch (error) {
          report("confirmation", error);
        }
      }
    }

    // 3. The operator's "you have a lead" alert — the feature operators ask for first.
    const notifyEmails = definition?.settings?.notifyEmails ?? [];
    for (const [index, address] of notifyEmails.entries()) {
      try {
        await deps.notify(payload.orgId, {
          trigger: "form-submitted",
          to: address,
          locale: typeof row.meta.locale === "string" ? row.meta.locale : undefined,
          variables: {
            form_title: definition?.title ?? "",
            respondent: answer.email ?? answer.phone ?? "",
          },
          idempotencyKey: `form:${row.id}:operator:${index}`,
        });
      } catch (error) {
        report("operator-notify", error);
      }
    }

    // 4. Audience membership — only for a signed-in respondent; an anonymous submission has no subject to attach to
    //    until the comms contact record exists (RFC-COMMS-001).
    if (deps.audiences && payload.subjectUserId) {
      try {
        await deps.audiences.processActivity({
          orgId: payload.orgId,
          activityId: `${row.id}`,
          type: FORM_SUBMITTED_ACTIVITY_TYPE,
          version: FORM_SUBMITTED_ACTIVITY_VERSION,
          subjectUserId: payload.subjectUserId,
          occurredAt: row.createdAt,
          facts: {
            form_id: payload.formId,
            form_version: version,
            consent_granted: consentGranted,
          },
        });
      } catch (error) {
        report("audience", error);
      }
    }
  });
}
