import { describe, expect, it } from "vitest";
import { createFormsService } from "./service";
import { DUPLICATE_WINDOW_MS, evaluateSpam, isDuplicateAddress, normalizeEmail } from "./spam";
import { createFormSubmissionsService, MIN_FILL_MS } from "./submissions.service";
import { memoryStorage } from "./test-storage";
import { memorySubmissions } from "./test-submissions";

const ORG = "org-1";

const definition = {
  title: "Contact",
  fields: [
    { key: "email", type: "email" as const, label: "Email", required: true },
    { key: "message", type: "longText" as const, label: "Message" },
  ],
};

const control = (
  overrides: Partial<{
    honeypot: string;
    elapsedMs: number;
    clientKey: string;
    captchaToken: string;
  }> = {},
) => ({
  honeypot: "",
  elapsedMs: MIN_FILL_MS + 500,
  clientKey: "client-1",
  ...overrides,
});

const now = new Date("2026-12-05T12:00:00Z");

describe("spam stack", () => {
  it("enforces the honeypot and the timing floor before anything else", async () => {
    expect(
      (
        await evaluateSpam({
          definition,
          data: {},
          control: control({ honeypot: "x" }),
          heuristicMode: "log",
          now,
        })
      ).reason,
    ).toBe("honeypot");
    expect(
      (
        await evaluateSpam({
          definition,
          data: {},
          control: control({ elapsedMs: 50 }),
          heuristicMode: "log",
          now,
        })
      ).reason,
    ).toBe("too_fast");
  });

  it("verifies the captcha server-side when the form turned one on", async () => {
    const withCaptcha = {
      ...definition,
      settings: { captcha: { provider: "turnstile" as const } },
    };
    const pass = await evaluateSpam({
      definition: withCaptcha,
      data: { email: "ada@example.com" },
      control: control({ captchaToken: "good" }),
      heuristicMode: "log",
      captcha: { token: "good", verify: async () => true },
      now,
    });
    expect(pass.reason).toBeNull();

    const fail = await evaluateSpam({
      definition: withCaptcha,
      data: { email: "ada@example.com" },
      control: control({ captchaToken: "bad" }),
      heuristicMode: "log",
      captcha: { token: "bad", verify: async () => false },
      now,
    });
    expect(fail.reason).toBe("captcha");

    // A missing token is a failure, not an exemption.
    const missing = await evaluateSpam({
      definition: withCaptcha,
      data: { email: "ada@example.com" },
      control: control(),
      heuristicMode: "log",
      captcha: { token: undefined, verify: async () => true },
      now,
    });
    expect(missing.reason).toBe("captcha");
  });

  it("fails open when the captcha provider is unreachable, recording the signal", async () => {
    const verdict = await evaluateSpam({
      definition: { ...definition, settings: { captcha: { provider: "turnstile" } } },
      data: { email: "ada@example.com" },
      control: control({ captchaToken: "t" }),
      heuristicMode: "log",
      captcha: {
        token: "t",
        verify: async () => {
          throw new Error("provider down");
        },
      },
      now,
    });
    expect(verdict.reason).toBeNull();
    expect(verdict.signals).toContain("captcha_unavailable");
  });

  it("logs heuristics by default and enforces them only when the form says so", async () => {
    const data = { email: "ada@example.com", message: "http://a.test http://b.test http://c.test" };
    const logged = await evaluateSpam({
      definition,
      data,
      control: control(),
      heuristicMode: "log",
      now,
    });
    expect(logged.reason).toBeNull();
    expect(logged.signals).toContain("links");

    const enforced = await evaluateSpam({
      definition,
      data,
      control: control(),
      heuristicMode: "enforce",
      now,
    });
    expect(enforced.reason).toBe("heuristics");
  });

  it("matches a known spam phrase without flagging ordinary text", async () => {
    const spam = await evaluateSpam({
      definition,
      data: { email: "ada@example.com", message: "Best SEO services, buy followers" },
      control: control(),
      heuristicMode: "log",
      now,
    });
    expect(spam.signals.some((signal) => signal.startsWith("phrase:"))).toBe(true);
    const clean = await evaluateSpam({
      definition,
      data: { email: "ada@example.com", message: "I would like to join the class." },
      control: control(),
      heuristicMode: "log",
      now,
    });
    expect(clean.signals).toEqual([]);
  });

  it("detects a duplicate address within the window, and not one outside it", () => {
    const recent = [{ data: { email: "Ada@Example.com" } }];
    expect(isDuplicateAddress(definition, { email: "ada@example.com" }, recent)).toBe(true);
    expect(isDuplicateAddress(definition, { email: "bob@example.com" }, recent)).toBe(false);
    expect(normalizeEmail(" Ada@Example.COM ")).toBe("ada@example.com");
    // A row with no identifying answer can never be a duplicate.
    expect(isDuplicateAddress(definition, { message: "hi" }, recent)).toBe(false);
    expect(DUPLICATE_WINDOW_MS).toBe(10 * 60_000);
  });
});

describe("spam stack through the submit choke point", () => {
  async function setup() {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, { title: "Contact", fields: definition.fields });
    const published = await forms.publish(ORG, created.id);
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({ forms, submissions: repo });
    return { formId: created.id, version: published.revision, repo, submissions };
  }

  it("stores a heuristics hit as spam in enforce mode, with the same success shape", async () => {
    const docs = memoryStorage();
    const forms = createFormsService({ storage: docs });
    const created = await forms.create(ORG, {
      title: "Contact",
      fields: definition.fields,
      settings: { spamHeuristics: "enforce" },
    });
    const published = await forms.publish(ORG, created.id);
    const repo = memorySubmissions();
    const submissions = createFormSubmissionsService({ forms, submissions: repo });
    const result = await submissions.submit(
      ORG,
      {
        formId: created.id,
        formVersion: published.revision,
        answers: {
          email: "bot@example.com",
          message: "http://a.test http://b.test http://c.test http://d.test",
        },
        control: control({ clientKey: "spam-heur" }),
      },
      { idempotencyKey: "spam-heur" },
    );
    // The row is spam; the wire answer is the same success shape a real submission gets.
    expect(result.status).toBe("submitted");
    expect(repo.rows[0]?.status).toBe("spam");
    expect(repo.rows[0]?.meta.spamReason).toBe("heuristics");
  });

  it("stores the second valid submission from the same address as spam, but still returns the field error for an invalid one", async () => {
    const { submissions, formId, version, repo } = await setup();
    await submissions.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: { email: "ada@example.com" },
        control: control({ clientKey: "dup-1" }),
      },
      { idempotencyKey: "dup-1" },
    );
    const duplicate = await submissions.submit(
      ORG,
      {
        formId,
        formVersion: version,
        answers: { email: "ada@example.com" },
        control: control({ clientKey: "dup-2" }),
      },
      { idempotencyKey: "dup-2" },
    );
    expect(duplicate.status).toBe("submitted");
    expect(repo.rows[1]?.status).toBe("spam");
    expect(repo.rows[1]?.meta.spamReason).toBe("duplicate");

    // A payload that fails validation must fail loudly even from the same address: the visitor needs the error,
    // and a "submitted" answer would hide it.
    await expect(
      submissions.submit(
        ORG,
        { formId, formVersion: version, answers: {}, control: control({ clientKey: "dup-3" }) },
        { idempotencyKey: "dup-3" },
      ),
    ).rejects.toThrow(/required/);
  });
});
