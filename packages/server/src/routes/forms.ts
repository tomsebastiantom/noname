import type { Hono } from "hono";
import {
  createFormConsentService,
  createFormPaymentsService,
  createFormSubmissionsService,
  createFormsRoutes,
  createFormsService,
  createFormUploadsService,
  type FormAssetDocumentWriter,
  type FormCheckoutPort,
  type FormConfirmationNotifier,
  type FormContactPort,
  type FormSubmissionAuditSink,
  type FormUploadStorage,
  type FormUploadTicketRepository,
  registerFormOutboundRouter,
} from "../domains/forms";
import { createPostgresFormSubmissionsRepository } from "../domains/forms/adapters/postgres";
import type { FormCaptchaVerifier } from "../domains/forms/spam";
import type { Database } from "../drizzle";

type FormsStorage = Parameters<typeof createFormsService>[0]["storage"];
type SubmissionsCounter = Parameters<typeof createFormSubmissionsService>[0]["counter"];

/**
 * Composes and mounts the forms domain, returning the services composition still reads: the forms service (a lookup and the outbound router), the submissions
 * service (capabilities, the outbound router, the retention sweep), the submissions repository (the reports export) and the capture services (uploads,
 * payments, consent) when their primitives are supplied.
 *
 * Capture is optional per primitive, and every absence fails closed: no checkout adapter means a paid form cannot publish, no verifier means a captcha form
 * cannot publish, no ticket repository means uploads refuse. That is why the block is threaded rather than defaulted here (RFC-FORM-003 §3).
 */
export function mountFormRoutes(
  app: Hono,
  options: {
    db: Database;
    storage: FormsStorage;
    counter: SubmissionsCounter;
    /** Event subscriptions, plus the services the outbound router fans out to (other domains' services, passed in). */
    outbound: Omit<
      Parameters<typeof registerFormOutboundRouter>[0],
      "submissions" | "forms" | "consent"
    >;
    /** Domain-event publisher (a settlement announces `forms.payment_settled`). */
    emit?: (event: string, payload: unknown) => void;
    /**
     * The audit sink bulk operations write one row per changed submission to (RFC-FORM-003 §6). Composition supplies
     * `evidence.service.audit`; absent, the operations still run and report `audited: 0` — a visible gap rather than
     * a claim the trail cannot support.
     */
    audit?: FormSubmissionAuditSink;
    /** Capture primitives. Each is independent; the service that needs a missing one refuses rather than degrading silently. */
    capture?: {
      uploadTickets?: FormUploadTicketRepository;
      uploadStorage?: FormUploadStorage;
      assetDocuments?: FormAssetDocumentWriter;
      checkout?: FormCheckoutPort;
      captcha?: FormCaptchaVerifier;
      captchaAvailable?: boolean;
      contact?: FormContactPort;
      notifier?: FormConfirmationNotifier;
    };
  },
): {
  formsService: ReturnType<typeof createFormsService>;
  formSubmissions: ReturnType<typeof createFormSubmissionsService>;
  formSubmissionsRepository: ReturnType<typeof createPostgresFormSubmissionsRepository>;
  formUploads: ReturnType<typeof createFormUploadsService> | undefined;
  formPayments: ReturnType<typeof createFormPaymentsService>;
  formConsent: ReturnType<typeof createFormConsentService>;
} {
  const capture = options.capture;
  const formsService = createFormsService({
    storage: options.storage,
    ...(capture?.checkout ? { checkout: capture.checkout } : {}),
    ...(capture ? { captchaAvailable: () => capture.captchaAvailable === true } : {}),
  });
  const formSubmissionsRepository = createPostgresFormSubmissionsRepository(options.db);
  const formUploads =
    capture?.uploadTickets && capture.uploadStorage
      ? createFormUploadsService({
          forms: formsService,
          tickets: capture.uploadTickets,
          storage: capture.uploadStorage,
          ...(capture.assetDocuments ? { assets: capture.assetDocuments } : {}),
          counter: options.counter,
        })
      : undefined;
  const formPayments = createFormPaymentsService({
    ...(capture?.checkout ? { checkout: capture.checkout } : {}),
    submissions: formSubmissionsRepository,
    forms: formsService,
    ...(options.emit ? { emit: options.emit } : {}),
  });
  const formConsent = createFormConsentService({
    submissions: formSubmissionsRepository,
    forms: formsService,
    ...(capture?.contact ? { contact: capture.contact } : {}),
    ...(capture?.notifier ? { notifier: capture.notifier } : {}),
  });
  const formSubmissions = createFormSubmissionsService({
    forms: formsService,
    submissions: formSubmissionsRepository,
    counter: options.counter,
    ...(formUploads ? { uploads: formUploads } : {}),
    payments: formPayments,
    ...(capture?.captcha ? { captcha: capture.captcha } : {}),
    ...(options.audit ? { audit: options.audit } : {}),
  });
  // The outbound router is registration, not mounting: it belongs here, beside the services it fans out from, so composition has one call site to forget
  // rather than two to keep in step (SRV-C-02).
  registerFormOutboundRouter({
    ...options.outbound,
    submissions: formSubmissions,
    forms: formsService,
    consent: formConsent,
  });

  app.route(
    "/api/forms",
    // The same sink the bulk actions use: a credential change (password set or cleared) is an event the evidence chain
    // must hold, and it is the one settings write that deserves one.
    createFormsRoutes(formsService, formSubmissions, {
      ...(options.audit ? { audit: options.audit } : {}),
    }),
  );
  return {
    formsService,
    formSubmissions,
    formSubmissionsRepository,
    formUploads,
    formPayments,
    formConsent,
  };
}
