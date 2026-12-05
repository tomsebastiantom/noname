import { type FormDefinition, identifyingAnswer } from "@noname/documents";
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import type { FormSubmissionsRepository, SubmissionDTO } from "./ports";
import { signCaptureToken, verifyCaptureToken } from "./tokens";

/**
 * Double opt-in, and the opt-out that must not be a side door (RFC-FORM-003 §3.5).
 *
 * Consent written by a form is a *claim* until it is confirmed: the base stores `consent_at`, which proves the
 * checkbox was rendered and clicked, not that the address belongs to the person. The confirmation mail carries a
 * signed, single-use token; only its return flips the row to marketing-eligible. Without that, "double opt-in" is a
 * label over a column.
 *
 * **Degraded mode is explicit, not silent** (RFC §3.5): without the COMMS-001 contact store wired, consent is still
 * stored and reported and the confirmation mail is still sent, but there is no contact to mark — the result says so
 * (`contactConfirmed: false`) instead of pretending.
 *
 * The opt-out writes are the other half. RFC-FORM-003 §3.5 (2026-11-23) says one click writes the purpose
 * unsubscribe **and** the channel suppression; RFC-COMMS-001 §4.3 was corrected on 2026-11-25 to say a one-click
 * `List-Unsubscribe` withdraws marketing consent *only* (a suppression would stop receipts the person still
 * expects). Both are honoured by separating the two actions: a deliberate "stop all email" from the form writes
 * **both**; the RFC 8058 header path (notifications domain) stays consent-only. `scope` is that distinction, and it
 * is required rather than defaulted, so a caller cannot pick one by accident.
 */

export interface FormContactPort {
  /** The COMMS-001 contact for an address, if one exists. */
  findByEmail(orgId: string, email: string): Promise<{ contactId: string } | null>;
  /** Marketing consent withdrawn (append-only ledger + contact event). */
  withdrawMarketingConsent(
    orgId: string,
    contactId: string,
    evidence: Record<string, unknown>,
  ): Promise<void>;
  /** The deliberate "never again, any purpose, this channel" write. Address-keyed, so it works without a contact. */
  suppress(
    orgId: string,
    input: { channel: "email"; address: string; reason: "unsubscribe" },
  ): Promise<void>;
  /** Present on the confirmation path only when the composition has a contact store. */
  grantMarketingConsent?(
    orgId: string,
    contactId: string,
    evidence: Record<string, unknown>,
  ): Promise<void>;
}

export interface FormConfirmationNotifier {
  notify(
    orgId: string,
    input: {
      trigger: string;
      to: string;
      variables?: Record<string, string>;
      locale?: string;
      idempotencyKey?: string;
    },
  ): Promise<unknown>;
}

export type OptoutScope = "marketing" | "all";

export interface FormConsentService {
  /** Sends the confirmation mail with a signed link. Returns `sent:false` with a reason when the form does not ask. */
  sendConfirmation(
    orgId: string,
    submissionId: string,
    definition: FormDefinition,
  ): Promise<{ sent: boolean; reason?: string }>;
  /** Sends a signed resume link to the address on a partial (RFC-FORM-003 §5.2 rule 6). */
  requestResume(
    orgId: string,
    input: { formId: string; clientKey: string },
  ): Promise<{ sent: boolean; reason?: string }>;
  /** The confirmation landing action. Idempotent: a second click is a success, not an error. */
  confirm(
    orgId: string,
    token: string,
  ): Promise<{
    submissionId: string;
    confirmed: boolean;
    alreadyConfirmed: boolean;
    contactConfirmed: boolean;
  }>;
  /** The opt-out landing action. `all` writes both the withdrawal and the suppression. */
  optout(
    orgId: string,
    input: { token: string; scope: OptoutScope },
  ): Promise<{
    submissionId: string;
    withdrawn: boolean;
    suppressed: boolean;
    /** Null in degraded mode (no contact store), which is why the suppression still lands. */
    email: string | null;
  }>;
}

export function createFormConsentService(deps: {
  submissions: Pick<
    FormSubmissionsRepository,
    "findById" | "findByClientKey" | "markConfirmed" | "markConfirmationSent"
  >;
  forms?: {
    resolveVersion(
      orgId: string,
      formId: string,
      revision: number,
    ): Promise<{ definition: FormDefinition } | null>;
  };
  contact?: FormContactPort;
  notifier?: FormConfirmationNotifier;
  now?: () => Date;
}): FormConsentService {
  const now = deps.now ?? (() => new Date());

  async function loadRow(orgId: string, submissionId: string): Promise<SubmissionDTO> {
    const row = await deps.submissions.findById(orgId, submissionId);
    if (!row) throw new NotFoundError("Submission", submissionId);
    return row;
  }

  function emailOf(row: SubmissionDTO, definition: FormDefinition): string | null {
    return identifyingAnswer(definition, row.data).email?.trim() ?? null;
  }

  /**
   * The row's definition, for the two landing actions.
   *
   * They used to read `row.data.email` by name — wrong for any form whose address field is `work_email`, `contact`
   * or localised: the confirmation mail was sent (that path used `identifyingAnswer`) and then the confirmation
   * could never grant consent, and opt-out threw "no address". That is a compliance defect, not a naming
   * preference, so all three paths now resolve the same way.
   */
  async function definitionOf(row: SubmissionDTO): Promise<FormDefinition | null> {
    if (!deps.forms) return null;
    const snapshot = await deps.forms.resolveVersion(row.orgId, row.formId, row.formVersion);
    return snapshot?.definition ?? null;
  }

  return {
    async sendConfirmation(orgId, submissionId, definition) {
      if (definition.settings?.doubleOptIn !== true) return { sent: false, reason: "not_required" };
      if (!deps.notifier) return { sent: false, reason: "no_notifier" };
      const row = await loadRow(orgId, submissionId);
      const email = emailOf(row, definition);
      if (!email) return { sent: false, reason: "no_address" };
      // Already confirmed or already sent: a retried submit must not mail the same person twice.
      if (row.confirmedAt) return { sent: false, reason: "already_confirmed" };
      if (row.confirmationSentAt) return { sent: false, reason: "already_sent" };
      const token = signCaptureToken(
        { kind: "confirm", orgId, formId: row.formId, submissionId: row.id },
        { now: now() },
      );
      await deps.notifier.notify(orgId, {
        trigger: definition.settings?.confirmationTrigger?.trim() || "form-confirmation-required",
        to: email,
        variables: {
          form_title: definition.title,
          confirm_url_token: token,
        },
        ...(typeof row.meta.locale === "string" ? { locale: row.meta.locale } : {}),
        idempotencyKey: `form:${row.id}:double-opt-in`,
      });
      await deps.submissions.markConfirmationSent(orgId, row.id, now());
      return { sent: true };
    },

    async requestResume(orgId, input) {
      if (!deps.notifier) return { sent: false, reason: "no_notifier" };
      const row = await deps.submissions.findByClientKey(orgId, input.formId, input.clientKey);
      if (row?.status !== "partial") return { sent: false, reason: "no_partial" };
      const snapshot = deps.forms
        ? await deps.forms.resolveVersion(orgId, row.formId, row.formVersion)
        : null;
      // The same extraction as the confirmation: any identifying field type, never a key named `email`.
      const email = snapshot
        ? (identifyingAnswer(snapshot.definition, row.data).email?.trim() ?? "")
        : typeof row.data.email === "string"
          ? row.data.email.trim()
          : "";
      if (!email) return { sent: false, reason: "no_address" };
      const token = signCaptureToken(
        {
          kind: "resume",
          orgId,
          formId: row.formId,
          submissionId: row.id,
          ...(row.clientKey === null ? {} : { clientKey: row.clientKey }),
        },
        {
          now: now(),
          // The per-form window is honoured; the constant is the default when the operator did not set one.
          ...(snapshot?.definition.settings?.resumeTtlDays
            ? { ttlSeconds: snapshot.definition.settings.resumeTtlDays * 24 * 60 * 60 }
            : {}),
        },
      );
      await deps.notifier.notify(orgId, {
        trigger: "form-resume",
        to: email,
        variables: {
          form_title: snapshot?.definition.title ?? "",
          resume_url_token: token,
        },
        ...(typeof row.meta.locale === "string" ? { locale: row.meta.locale } : {}),
        idempotencyKey: `form:${row.id}:resume`,
      });
      return { sent: true };
    },

    async confirm(orgId, token) {
      const payload = verifyCaptureToken(token, "confirm", now());
      if (!payload)
        throw new ValidationError("token", "this confirmation link is invalid or expired");
      // The token is scoped to a tenant; presenting another tenant's token on this host proves nothing.
      if (payload.orgId !== orgId) throw new NotFoundError("Submission", payload.submissionId);
      const row = await loadRow(orgId, payload.submissionId);
      const confirmed = await deps.submissions.markConfirmed(orgId, row.id, now());
      if (!confirmed)
        return {
          submissionId: row.id,
          confirmed: true,
          alreadyConfirmed: true,
          contactConfirmed: false,
        };

      let contactConfirmed = false;
      const definition = await definitionOf(row);
      const email = definition
        ? identifyingAnswer(definition, row.data).email?.trim()
        : typeof row.data.email === "string"
          ? row.data.email.trim()
          : null;
      if (deps.contact?.grantMarketingConsent && email) {
        const contact = await deps.contact.findByEmail(orgId, email);
        if (contact) {
          await deps.contact.grantMarketingConsent(orgId, contact.contactId, {
            submissionId: row.id,
            formId: row.formId,
            source: "form-double-opt-in",
          });
          contactConfirmed = true;
        }
      }
      return { submissionId: row.id, confirmed: true, alreadyConfirmed: false, contactConfirmed };
    },

    async optout(orgId, input) {
      const payload = verifyCaptureToken(input.token, "optout", now());
      if (!payload)
        throw new ValidationError("token", "this unsubscribe link is invalid or expired");
      if (payload.orgId !== orgId) throw new NotFoundError("Submission", payload.submissionId);
      const row = await loadRow(orgId, payload.submissionId);

      const definition = await definitionOf(row);
      const email = definition
        ? (identifyingAnswer(definition, row.data).email?.trim() ?? "")
        : typeof row.data.email === "string"
          ? row.data.email.trim()
          : "";
      if (!email)
        throw new ValidationError("token", "this submission has no address to unsubscribe");
      const address = email.toLowerCase();

      let withdrawn = false;
      let suppressed = false;
      const contact = deps.contact ? await deps.contact.findByEmail(orgId, address) : null;
      if (contact && deps.contact) {
        await deps.contact.withdrawMarketingConsent(orgId, contact.contactId, {
          submissionId: row.id,
          formId: row.formId,
          scope: input.scope,
          source: "form-opt-out",
        });
        withdrawn = true;
      }
      if (input.scope === "all") {
        if (!deps.contact) {
          // A deployment without the contact store cannot keep the "stop everything" promise. Saying so is the
          // honest answer; silently recording only the click would be the side door COMMS-001 §4.3 forbids.
          throw new ServiceUnavailableError(
            "this deployment has no contact store, so a stop-all opt-out cannot be recorded",
          );
        }
        // Address-keyed, so it lands even when there is no contact row (RFC §3.5 degraded mode).
        await deps.contact.suppress(orgId, {
          channel: "email",
          address,
          reason: "unsubscribe",
        });
        suppressed = true;
      }
      return { submissionId: row.id, withdrawn, suppressed, email: contact ? address : null };
    },
  };
}
