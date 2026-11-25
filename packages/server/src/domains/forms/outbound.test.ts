import { beforeEach, describe, expect, it, vi } from "vitest";
import { FormEvents } from "./events";
import { registerFormOutboundRouter } from "./outbound";
import type { FormsService, SubmissionDTO } from "./ports";
import type { FormSubmissionsService } from "./submissions.service";

const ORG = "org-1";
const FORM_ID = "11111111-1111-4111-8111-111111111111";

function submission(overrides: Partial<SubmissionDTO> = {}): SubmissionDTO {
  return {
    id: "sub-1",
    orgId: ORG,
    formId: FORM_ID,
    formVersion: 1,
    status: "submitted",
    data: { name: "Ada", email: "ada@example.com", consent: { granted: true, version: "v1" } },
    meta: { locale: "en-US" },
    consentAt: new Date(),
    consentVersion: "v1",
    clientKey: "c1",
    retentionUntil: null,
    createdAt: new Date(),
    deletedAt: null,
    ...overrides,
  };
}

describe("forms outbound fan-out", () => {
  let handlers: Map<string, (payload: unknown) => Promise<void>>;
  let notify: ReturnType<typeof vi.fn>;
  let deliverOutbound: ReturnType<typeof vi.fn>;
  let processActivity: ReturnType<typeof vi.fn>;

  function wire(options: { row?: SubmissionDTO | null; settings?: Record<string, unknown> } = {}) {
    handlers = new Map();
    notify = vi.fn(async () => ({}));
    deliverOutbound = vi.fn(async () => ({}));
    processActivity = vi.fn(async () => ({}));

    const submissions = {
      get: vi.fn(async () => (options.row === undefined ? submission() : options.row)),
    } as unknown as FormSubmissionsService;
    const forms = {
      resolveVersion: vi.fn(async () => ({
        formId: FORM_ID,
        revision: 1,
        frozenAt: new Date(),
        definition: {
          title: "Spring intake",
          fields: [
            { key: "email", type: "email" as const, label: "Email" },
            { key: "name", type: "text" as const, label: "Name" },
          ],
          settings: {
            confirmationTrigger: "form.confirm",
            notifyEmails: ["ops@example.com"],
            ...options.settings,
          },
        },
      })),
    } as unknown as FormsService;

    registerFormOutboundRouter({
      subscribe: (event, handler) => handlers.set(event, handler),
      submissions,
      forms,
      notify,
      webhooks: { deliverOutbound } as never,
      audiences: { processActivity },
      onError: () => {},
    });
  }

  beforeEach(() => wire());

  async function dispatch(payload: Record<string, unknown> = {}) {
    const handler = handlers.get(FormEvents.SUBMITTED);
    expect(handler).toBeTruthy();
    await handler?.({
      orgId: ORG,
      formId: FORM_ID,
      formVersion: 1,
      submissionId: "sub-1",
      subjectUserId: "user-1",
      ...payload,
    });
  }

  it("subscribes to forms.submitted", () => {
    expect([...handlers.keys()]).toEqual([FormEvents.SUBMITTED]);
  });

  it("delivers the webhook with the submission data", async () => {
    await dispatch();
    expect(deliverOutbound).toHaveBeenCalledWith(
      ORG,
      "forms.submitted",
      expect.objectContaining({ submissionId: "sub-1", formId: FORM_ID, data: expect.any(Object) }),
    );
  });

  it("sends the confirmation to the respondent and the alert to the operator", async () => {
    await dispatch();
    const triggers = notify.mock.calls.map((call) => (call[1] as { trigger: string }).trigger);
    expect(triggers).toEqual(["form.confirm", "form.submitted"]);
    expect((notify.mock.calls[0]?.[1] as { to?: string } | undefined)?.to).toBe("ada@example.com");
    expect((notify.mock.calls[1]?.[1] as { to?: string } | undefined)?.to).toBe("ops@example.com");
  });

  it("records an audience activity for a signed-in respondent", async () => {
    await dispatch();
    expect(processActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "forms.submitted",
        version: 1,
        subjectUserId: "user-1",
        facts: { form_id: FORM_ID, form_version: 1, consent_granted: true },
      }),
    );
  });

  it("skips the activity for an anonymous respondent", async () => {
    await dispatch({ subjectUserId: undefined });
    expect(processActivity).not.toHaveBeenCalled();
  });

  it("isolates a failing effect — a broken email does not stop the webhook or the activity", async () => {
    notify.mockRejectedValueOnce(new Error("provider down"));
    await dispatch();
    expect(deliverOutbound).toHaveBeenCalled();
    expect(processActivity).toHaveBeenCalled();
  });

  it("does nothing for a missing submission", async () => {
    wire({ row: null });
    await dispatch();
    expect(deliverOutbound).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});
