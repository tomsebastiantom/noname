import { describe, expect, it } from "vitest";
import { DomainError, ValidationError } from "../../kernel/errors/domain-error";
import { createFormsService } from "./service";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

/**
 * The password gate on the public surface (RFC-FORM-003 §5.3).
 *
 * The RFC's four conditions are "closed page", "response cap", "password" and "manual pause". This file is the third:
 * a form whose published revision carries a password hash must not serve its definition, accept a row or store a
 * partial until the request presents a valid signed token — and the gate must be *frozen*, so a draft edit is not a
 * way to change what a visitor is asked for.
 *
 * The properties pinned here are the ones a gate gets wrong silently: the definition leaks in the payload of the gate
 * page, the hash leaks in the rendered definition, a submit is refused but a partial is not, the password is compared
 * against the draft instead of the published revision, and an archived gated form asks for a password to tell the
 * visitor it is closed.
 */

const ORG = "org-1";

const fields = [{ key: "email", type: "email" as const, label: "Email", required: true }];

function control(clientKey: string) {
  return { honeypot: "", elapsedMs: MIN_FILL_MS + 500, clientKey };
}

/** A published, gated form. The password is hashed by the settings route, exactly as production does it. */
async function gated(options: { partial?: boolean } = {}) {
  const storage = memoryStorage();
  const forms = createFormsService({ storage });
  const created = await forms.create(ORG, {
    title: "Gated intake",
    fields,
    ...(options.partial === true ? { settings: { partialCapture: { enabled: true } } } : {}),
  });
  const withPassword = await forms.patchSettings(ORG, created.id, { password: "open sesame" });
  const published = await forms.publish(ORG, created.id);
  const repo = memorySubmissions();
  const submissions = createFormSubmissionsService({ forms, submissions: repo });
  return {
    forms,
    repo,
    submissions,
    formId: created.id,
    slug: withPassword.slug,
    version: published.revision,
  };
}

async function unlock(harness: Awaited<ReturnType<typeof gated>>): Promise<string> {
  return (await harness.submissions.unlockWithPassword(ORG, harness.slug, "open sesame"))
    .accessToken;
}

describe("a gated form's public render", () => {
  it("answers the gate page — and ships no field, no setting and no title", async () => {
    const harness = await gated();
    const result = await harness.submissions.render(ORG, harness.slug);
    expect(result.closed).toBe(true);
    if (!result.closed) throw new Error("expected the gate page");
    expect(result.reason).toBe("password");
    expect(result.message).toContain("password-protected");
    // The whole point of a gate: a stranger holding a forwarded link learns nothing about the form.
    const payload = JSON.stringify(result);
    expect(payload).not.toContain("Gated intake");
    expect(payload).not.toContain("fields");
    expect(payload).not.toContain("open sesame");
  });

  it("renders the form once the token is presented, without the stored hash", async () => {
    const harness = await gated();
    const token = await unlock(harness);
    const result = await harness.submissions.render(ORG, harness.slug, undefined, token);
    expect(result.closed).toBe(false);
    if (result.closed) throw new Error("expected the form");
    expect(result.form.definition.title).toBe("Gated intake");
    // The credential is a hash on the row and must never reach a browser: the projection is the only thing sent.
    const secret = (await harness.forms.get(ORG, harness.formId))?.definition.settings;
    expect(secret).toBeDefined();
    const payload = JSON.stringify(result);
    expect(payload).not.toContain('"password"');
    expect(payload).not.toContain('"salt"');
    expect(payload).not.toContain('"hash"');
    expect(result.form.definition.settings?.passwordProtected).toBe(true);
  });

  it("refuses an expired token: the gate page again, never the definition", async () => {
    const harness = await gated();
    const token = await unlock(harness);
    const later = new Date(Date.now() + 31 * 60_000);
    const submissions = createFormSubmissionsService({
      forms: harness.forms,
      submissions: harness.repo,
      now: () => later,
    });
    const result = await submissions.render(ORG, harness.slug, undefined, token);
    expect(result.closed).toBe(true);
    if (result.closed) expect(result.reason).toBe("password");
  });

  it("leaves an ungated form exactly as it was", async () => {
    const storage = memoryStorage();
    const forms = createFormsService({ storage });
    const created = await forms.create(ORG, { title: "Open", fields });
    await forms.publish(ORG, created.id);
    const submissions = createFormSubmissionsService({ forms, submissions: memorySubmissions() });
    const result = await submissions.render(ORG, created.slug);
    expect(result.closed).toBe(false);
  });

  it("shows the archived page for a paused gated form — not a password box for a closed form", async () => {
    const harness = await gated();
    await harness.forms.archive(ORG, harness.formId);
    const result = await harness.submissions.render(ORG, harness.slug);
    expect(result.closed).toBe(true);
    // Asking for a password in order to read "this form has been closed" is theatre, and it leaks that the slug is
    // a real form to anyone who tries. The pause wins.
    if (result.closed) expect(result.reason).toBe("archived");
  });
});

describe("a gated form's writes", () => {
  it("refuses a submit without a token, with the gate's own code", async () => {
    const harness = await gated();
    const attempt = harness.submissions.submit(
      ORG,
      {
        formId: harness.formId,
        formVersion: harness.version,
        answers: { email: "ada@example.com" },
        control: control("k-gate"),
      },
      { idempotencyKey: "k-gate" },
    );
    await expect(attempt).rejects.toBeInstanceOf(DomainError);
    await expect(attempt).rejects.toMatchObject({
      code: "FORM_PASSWORD_REQUIRED",
      httpStatus: 403,
    });
    // Nothing was written: the refusal happens before the row, which is what "refuse" means.
    expect(harness.repo.rows).toHaveLength(0);
  });

  it("accepts the submit with the token, and still refuses a token for another form", async () => {
    const harness = await gated();
    const token = await unlock(harness);
    const result = await harness.submissions.submit(
      ORG,
      {
        formId: harness.formId,
        formVersion: harness.version,
        answers: { email: "ada@example.com" },
        control: control("k-ok"),
        access: token,
      },
      { idempotencyKey: "k-ok" },
    );
    expect(result.status).toBe("submitted");

    // A second gated form in the same tenant: the token's claim names the first form, so it cannot open this one.
    const other = await harness.forms.create(ORG, { title: "Other", fields });
    await harness.forms.patchSettings(ORG, other.id, { password: "another password" });
    const publishedOther = await harness.forms.publish(ORG, other.id);
    await expect(
      harness.submissions.submit(
        ORG,
        {
          formId: other.id,
          formVersion: publishedOther.revision,
          answers: { email: "grace@example.com" },
          control: control("k-other"),
          access: token,
        },
        { idempotencyKey: "k-other" },
      ),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_REQUIRED" });
  });

  it("refuses a partial save without a token, because a partial is the respondent's data too", async () => {
    const harness = await gated({ partial: true });
    await expect(
      harness.submissions.savePartial(ORG, {
        formId: harness.formId,
        formVersion: harness.version,
        answers: { email: "ada@example.com" },
        control: { clientKey: "k-partial" },
      }),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_REQUIRED" });
    expect(harness.repo.rows).toHaveLength(0);

    const token = await unlock(harness);
    const saved = await harness.submissions.savePartial(ORG, {
      formId: harness.formId,
      formVersion: harness.version,
      answers: { email: "ada@example.com" },
      control: { clientKey: "k-partial" },
      access: token,
    });
    expect(saved.status).toBe("partial");
  });
});

describe("unlocking", () => {
  it("mints a token for the right password and refuses a wrong one by code", async () => {
    const harness = await gated();
    const grant = await harness.submissions.unlockWithPassword(ORG, harness.slug, "open sesame");
    expect(grant.accessToken.split(".")).toHaveLength(2);
    expect(Date.parse(grant.expiresAt)).toBeGreaterThan(Date.now());

    await expect(
      harness.submissions.unlockWithPassword(ORG, harness.slug, "open sesamf"),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_INVALID", httpStatus: 403 });
  });

  it("rate-limits attempts per address, because a digest does not stop an online guess", async () => {
    const storage = memoryStorage();
    const forms = createFormsService({ storage });
    const created = await forms.create(ORG, { title: "Gated", fields });
    await forms.patchSettings(ORG, created.id, { password: "open sesame" });
    await forms.publish(ORG, created.id);
    // A fixed-window counter keyed like the real one: the bucket is per form **per address**.
    const counts = new Map<string, number>();
    const submissions = createFormSubmissionsService({
      forms,
      submissions: memorySubmissions(),
      counter: {
        async increment(key: string) {
          const next = (counts.get(key) ?? 0) + 1;
          counts.set(key, next);
          return next;
        },
      },
      limits: { passwordPerWindow: 2, passwordWindowMs: 60_000 },
    });
    await expect(
      submissions.unlockWithPassword(ORG, created.slug, "wrong", { ipHash: "ip-1" }),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_INVALID" });
    await expect(
      submissions.unlockWithPassword(ORG, created.slug, "wrong again", { ipHash: "ip-1" }),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_INVALID" });
    // The third attempt is refused **before the digest is computed** — the right password is not even tried: the
    // throttle is the defence against online guessing, and the hash only makes the offline version expensive.
    await expect(
      submissions.unlockWithPassword(ORG, created.slug, "open sesame", { ipHash: "ip-1" }),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_THROTTLED", httpStatus: 429 });
    // A different address has its own bucket: one visitor's mistakes must not lock the form for everyone.
    await expect(
      submissions.unlockWithPassword(ORG, created.slug, "open sesame", { ipHash: "ip-2" }),
    ).resolves.toMatchObject({ accessToken: expect.any(String) });
  });

  it("refuses to unlock a form that has no gate, instead of answering a token nobody needs", async () => {
    const storage = memoryStorage();
    const forms = createFormsService({ storage });
    const created = await forms.create(ORG, { title: "Open", fields });
    await forms.publish(ORG, created.id);
    const submissions = createFormSubmissionsService({ forms, submissions: memorySubmissions() });
    await expect(
      submissions.unlockWithPassword(ORG, created.slug, "anything"),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("re-declares a live token so a reload does not re-prompt, and refuses a dead one", async () => {
    const harness = await gated();
    const token = await unlock(harness);
    const resumed = await harness.submissions.resumeAccess(ORG, harness.slug, token);
    expect(resumed?.accessToken).toBeTruthy();
    // Still a working claim for this form — that is what "resume" means. (Minted within the same second it is
    // byte-identical; the point is that the cookie's session survives a reload, not that the bytes change.)
    expect(
      (await harness.submissions.render(ORG, harness.slug, undefined, resumed?.accessToken)).closed,
    ).toBe(false);
    expect(await harness.submissions.resumeAccess(ORG, harness.slug, "garbage")).toBeNull();
  });
});

describe("the gate is frozen with the published revision", () => {
  /**
   * Like every other setting, the gate a visitor meets is the one their revision declared. The alternative — reading
   * the live draft — would let an editor silently open a form that is live and closed, or lock one whose visitors are
   * mid-sentence.
   */
  it("keeps the published password after the draft's is changed, until the next publish", async () => {
    const harness = await gated();
    await harness.forms.patchSettings(ORG, harness.formId, { password: "a different password" });

    // The old password still opens the published revision…
    const token = await unlock(harness);
    const rendered = await harness.submissions.render(ORG, harness.slug, undefined, token);
    expect(rendered.closed).toBe(false);
    // …and the new one does not, because it is not part of the revision a visitor was served.
    await expect(
      harness.submissions.unlockWithPassword(ORG, harness.slug, "a different password"),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_INVALID" });

    // Publishing the change is what moves the gate.
    await harness.forms.publish(ORG, harness.formId);
    const afterPublish = await harness.submissions.unlockWithPassword(
      ORG,
      harness.slug,
      "a different password",
    );
    expect(afterPublish.accessToken).toBeTruthy();
  });
});

/**
 * The **form** is gated, not one revision of it (RFC-FORM-003 §5.3).
 *
 * This is the bypass a per-revision check leaves open: publish a gated revision, keep a tab that loaded the version
 * before it, and send that version's number. `definitionForVersion` would hand back a contract whose settings have no
 * `password`, and the row would be written. The gate is therefore read from **both** the pinned revision and the one
 * published now, and either one is enough to require a token.
 */
describe("a stale tab cannot outlive the gate", () => {
  it("refuses a submit pinned to the pre-gate revision once a gated revision is published", async () => {
    const storage = memoryStorage();
    const forms = createFormsService({ storage });
    const created = await forms.create(ORG, {
      title: "Intake",
      fields,
      // Capture on, so the partial case reaches the gate rather than being refused for its own reason first.
      settings: { partialCapture: { enabled: true } },
    });
    // r1: published without a gate — the revision a tab has open.
    const r1 = await forms.publish(ORG, created.id);
    // The operator adds the password and publishes r2.
    await forms.patchSettings(ORG, created.id, { password: "open sesame" });
    const r2 = await forms.publish(ORG, created.id);
    const submissions = createFormSubmissionsService({ forms, submissions: memorySubmissions() });

    // The stale tab still says "revision 1", which is genuinely ungated.
    await expect(
      submissions.submit(
        ORG,
        {
          formId: created.id,
          formVersion: r1.revision,
          answers: { email: "ada@example.com" },
          control: control("stale"),
        },
        { idempotencyKey: "stale" },
      ),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_REQUIRED", httpStatus: 403 });

    // …and a partial save from the same tab is refused for the same reason.
    await expect(
      submissions.savePartial(ORG, {
        formId: created.id,
        formVersion: r1.revision,
        answers: { email: "ada@example.com" },
        control: { clientKey: "stale-partial" },
      }),
    ).rejects.toMatchObject({ code: "FORM_PASSWORD_REQUIRED" });

    // With the token, the stale revision submits — the answers are still validated against the contract that tab saw.
    const token = (await submissions.unlockWithPassword(ORG, created.slug, "open sesame"))
      .accessToken;
    const accepted = await submissions.submit(
      ORG,
      {
        formId: created.id,
        formVersion: r1.revision,
        answers: { email: "ada@example.com" },
        control: control("stale-ok"),
        access: token,
      },
      { idempotencyKey: "stale-ok" },
    );
    expect(accepted.status).toBe("submitted");
    expect(accepted.submissionId).toBeTruthy();
    expect(r2.revision).toBeGreaterThan(r1.revision);
  });
});
