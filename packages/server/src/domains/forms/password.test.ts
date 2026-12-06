import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FORM_ACCESS_COOKIE_PREFIX,
  formAccessCookie,
  formAccessCookieName,
  formAccessFingerprint,
  formAccessSatisfied,
  hashFormPassword,
  readCookie,
  verifyFormPassword,
} from "./password";
import { signFormAccessToken, verifyFormAccessToken } from "./tokens";

/**
 * The password gate's primitives (RFC-FORM-003 §5.3).
 *
 * Three properties are the whole feature, and each is pinned here because a mistake in any one of them is silent:
 *
 * 1. **Nothing recoverable is stored.** The stored value is a scrypt digest with a random salt; two hashes of the same
 *    password differ, and no field of the stored object contains the password.
 * 2. **Verification fails closed.** A wrong password, a tampered digest and a secret this build cannot check all
 *    answer "no" — a gate that cannot be verified must not open.
 * 3. **The token is scoped and short-lived.** A token for one org/form does not open another, and an expired one is
 *    refused, because the token is the only thing standing between a forwarded link and the form.
 */

const ORG = "org-1";
const FP = "fingerprint-1";
const FORM = "form-1";

describe("hashing a form password", () => {
  it("stores a scrypt digest with the parameters beside it, never the password", () => {
    const secret = hashFormPassword("correct horse battery staple");
    expect(secret.algorithm).toBe("scrypt");
    expect(secret.n).toBe(16_384);
    expect(secret.r).toBe(8);
    expect(secret.p).toBe(1);
    expect(secret.keylen).toBe(32);
    // Nothing in the stored object is the password, and the digest is not a plain hash of it either.
    const serialized = JSON.stringify(secret);
    expect(serialized).not.toContain("correct horse");
    expect(Buffer.from(secret.salt, "base64")).toHaveLength(16);
    expect(Buffer.from(secret.hash, "base64")).toHaveLength(32);
  });

  it("salts every hash, so two forms with the same password do not share a digest", () => {
    const first = hashFormPassword("same password twice");
    const second = hashFormPassword("same password twice");
    expect(first.salt).not.toBe(second.salt);
    expect(first.hash).not.toBe(second.hash);
    // …and both still verify, which is what makes the salt a value rather than decoration.
    expect(verifyFormPassword(first, "same password twice")).toBe(true);
    expect(verifyFormPassword(second, "same password twice")).toBe(true);
  });

  it("accepts the right password and refuses a wrong one, including prefixes and case variants", () => {
    const secret = hashFormPassword("open sesame");
    expect(verifyFormPassword(secret, "open sesame")).toBe(true);
    expect(verifyFormPassword(secret, "open sesamf")).toBe(false);
    // A prefix, an empty string and a case variant are all "not the password", never "close enough".
    expect(verifyFormPassword(secret, "open")).toBe(false);
    expect(verifyFormPassword(secret, "")).toBe(false);
    expect(verifyFormPassword(secret, "Open Sesame")).toBe(false);
  });

  it("fails closed on a secret this build cannot check", () => {
    // A row someone edited by hand, a future algorithm, a truncated digest: each must lock the form, not open it.
    expect(verifyFormPassword({ algorithm: "argon2id", salt: "a", hash: "b" }, "x")).toBe(false);
    expect(verifyFormPassword("hunter2", "hunter2")).toBe(false);
    expect(verifyFormPassword(null, "x")).toBe(false);
    expect(verifyFormPassword({ algorithm: "scrypt" }, "x")).toBe(false);
    const secret = hashFormPassword("real password");
    // A digest of a different length cannot be compared: refused before `timingSafeEqual` would throw.
    expect(
      verifyFormPassword(
        { ...secret, hash: Buffer.from("short").toString("base64") },
        "real password",
      ),
    ).toBe(false);
    // Parameters the runtime refuses (a cost above the memory cap) are a refusal, not a 500 at the visitor.
    expect(verifyFormPassword({ ...secret, n: 1_048_576, r: 32 }, "real password")).toBe(false);
  });
});

describe("the access token", () => {
  it("opens the form it was minted for, and nothing else", () => {
    const { token } = signFormAccessToken({ orgId: ORG, formId: FORM, fingerprint: FP });
    expect(verifyFormAccessToken(token, { orgId: ORG, formId: FORM, fingerprint: FP })).toBe(true);
    // Another form in the same tenant, and the same form id in another tenant: both refused.
    expect(verifyFormAccessToken(token, { orgId: ORG, formId: "form-2", fingerprint: FP })).toBe(
      false,
    );
    expect(verifyFormAccessToken(token, { orgId: "org-2", formId: FORM, fingerprint: FP })).toBe(
      false,
    );
  });

  it("expires, because a forwarded link must not stay open", () => {
    const now = new Date("2026-12-06T10:00:00.000Z");
    const { token, expiresAt } = signFormAccessToken(
      { orgId: ORG, formId: FORM, fingerprint: FP },
      { now },
    );
    expect(expiresAt.toISOString()).toBe("2026-12-06T10:30:00.000Z");
    expect(
      verifyFormAccessToken(token, {
        orgId: ORG,
        formId: FORM,
        fingerprint: FP,
        now: new Date("2026-12-06T10:29:59.000Z"),
      }),
    ).toBe(true);
    expect(
      verifyFormAccessToken(token, {
        orgId: ORG,
        formId: FORM,
        fingerprint: FP,
        now: new Date("2026-12-06T10:30:00.000Z"),
      }),
    ).toBe(false);
  });

  it("stops opening the form when the stored digest changes, so rotation means something", () => {
    // The token names the digest it was minted for (`fp`): an operator who rotates the password because a link leaked
    // takes effect immediately, instead of leaving the leaked cookie valid for the rest of its TTL.
    const { token } = signFormAccessToken({ orgId: ORG, formId: FORM, fingerprint: "old-digest" });
    expect(
      verifyFormAccessToken(token, {
        orgId: ORG,
        formId: FORM,
        fingerprint: "new-digest",
      }),
    ).toBe(false);
  });

  it("re-issues without extending when given the existing deadline", () => {
    // The resume path passes the token's own `exp`, so the window stays absolute from the password: a leaked cookie
    // cannot be kept alive by polling the resume endpoint.
    const deadline = new Date("2026-12-06T10:30:00.000Z");
    const reissued = signFormAccessToken(
      { orgId: ORG, formId: FORM, fingerprint: FP },
      { now: new Date("2026-12-06T10:20:00.000Z"), expiresAt: deadline },
    );
    expect(reissued.expiresAt.toISOString()).toBe(deadline.toISOString());
  });

  it("refuses a tampered or malformed token instead of throwing", () => {
    const { token } = signFormAccessToken({ orgId: ORG, formId: FORM, fingerprint: FP });
    const [payload, signature] = token.split(".") as [string, string];
    expect(
      verifyFormAccessToken(`${payload}x.${signature}`, {
        orgId: ORG,
        formId: FORM,
        fingerprint: FP,
      }),
    ).toBe(false);
    expect(
      verifyFormAccessToken(`${payload}.${signature}x`, {
        orgId: ORG,
        formId: FORM,
        fingerprint: FP,
      }),
    ).toBe(false);
    expect(verifyFormAccessToken("", { orgId: ORG, formId: FORM, fingerprint: FP })).toBe(false);
    expect(
      verifyFormAccessToken("not-a-token", { orgId: ORG, formId: FORM, fingerprint: FP }),
    ).toBe(false);
    // A capture token (another claim kind) signed with the same secret must not pass as an access token.
    expect(
      verifyFormAccessToken("eyJrIjoxfQ.abc", { orgId: ORG, formId: FORM, fingerprint: FP }),
    ).toBe(false);
  });
});

describe("the gate's decision", () => {
  it("opens an ungated form for every request", () => {
    expect(formAccessSatisfied(undefined, undefined, { orgId: ORG, formId: FORM })).toBe(true);
  });

  it("closes a gated form without a valid token", () => {
    const secret = hashFormPassword("a password");
    expect(formAccessSatisfied(secret, undefined, { orgId: ORG, formId: FORM })).toBe(false);
    expect(formAccessSatisfied(secret, "garbage", { orgId: ORG, formId: FORM })).toBe(false);
    const { token } = signFormAccessToken({
      orgId: ORG,
      formId: FORM,
      fingerprint: formAccessFingerprint(secret),
    });
    expect(formAccessSatisfied(secret, token, { orgId: ORG, formId: FORM })).toBe(true);
    // A token minted for a *different* digest (the password was rotated after it was issued) does not open it.
    const rotated = hashFormPassword("a new password");
    expect(formAccessSatisfied(rotated, token, { orgId: ORG, formId: FORM })).toBe(false);
  });

  it("closes a gate whose stored secret cannot be verified, instead of hashing garbage", () => {
    // `keylen: 0` derives a zero-length buffer, and `timingSafeEqual` on two empty buffers is true for *any* candidate:
    // a hand-edited row must not become a gate that opens for everything. The shape guard runs before the derivation.
    const zeroLength = {
      algorithm: "scrypt" as const,
      salt: Buffer.from("0123456789abcdef").toString("base64"),
      hash: "",
      n: 16_384,
      r: 8,
      p: 1,
      keylen: 0,
    };
    expect(verifyFormPassword(zeroLength, "anything")).toBe(false);
    const { token } = signFormAccessToken({ orgId: ORG, formId: FORM, fingerprint: "x" });
    expect(formAccessSatisfied(zeroLength, token, { orgId: ORG, formId: FORM })).toBe(false);
  });
});

describe("the cookie", () => {
  it("is HttpOnly, SameSite=Lax and path-rooted, so script cannot read it and a cross-site POST cannot carry it", () => {
    const cookie = formAccessCookie({ slug: "spring-intake", token: "t0ken" });
    expect(cookie).toContain(`${FORM_ACCESS_COOKIE_PREFIX}spring-intake=t0ken`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Max-Age=1800");
    // `Secure` is a production property: it would make every local dev unlock fail over plain http.
    if (process.env.NODE_ENV !== "production") expect(cookie).not.toContain("Secure");
  });

  it("is named per slug, so two unlocked forms do not overwrite each other", () => {
    expect(formAccessCookieName("a")).not.toBe(formAccessCookieName("b"));
  });

  it("reads one cookie out of a header without a parser", () => {
    const header = `other=1; ${FORM_ACCESS_COOKIE_PREFIX}spring=a.b; last=2`;
    expect(readCookie(header, `${FORM_ACCESS_COOKIE_PREFIX}spring`)).toBe("a.b");
    expect(readCookie(header, "missing")).toBeUndefined();
    expect(readCookie(undefined, "x")).toBeUndefined();
    // An empty value is "no cookie", not an empty token.
    expect(readCookie("x=; y=2", "x")).toBeUndefined();
  });
});

describe("no credential reaches a log", () => {
  /**
   * The rule is structural, not a promise: the gate's module imports no logger and no route logs the body. A source
   * assertion is the only way to keep that true as the code changes — a `logLine("debug", …, { password })` would
   * otherwise appear in a debugging commit and ship.
   */
  it("keeps the password module away from the logger and names no password in a log call", () => {
    const source = readFileSync(new URL("./password.ts", import.meta.url), "utf8");
    expect(source).not.toContain("logLine");
    expect(source).not.toContain("console.");
    // `candidate` is the parameter that holds what the visitor typed: it must never be an argument to a sink.
    expect(source).not.toMatch(/(noteSwallowed|logLine)\([^)]*\bcandidate\b/);
    const routes = readFileSync(new URL("./http/routes.ts", import.meta.url), "utf8");
    // The one route that receives a plaintext must not log it.
    expect(routes).not.toMatch(/logLine\([^)]*password/i);
    expect(routes).not.toContain("console.log");
  });

  it("never puts the submitted password into a refusal", async () => {
    // The refusal is a constant sentence: a message that echoed the value would put a credential in the client's
    // console, in a crash report, and in whatever the operator pastes into a ticket.
    const { createFormSubmissionsService } = await import("./submissions.service");
    const { createFormsService } = await import("./service");
    const { memoryStorage } = await import("./test-storage");
    const { memorySubmissions } = await import("./test-submissions");
    const storage = memoryStorage();
    const forms = createFormsService({ storage });
    const created = await forms.create(ORG, {
      title: "Gated",
      fields: [{ key: "email", type: "email", label: "Email", required: true }],
    });
    await forms.patchSettings(ORG, created.id, { password: "the-right-one" });
    await forms.publish(ORG, created.id);
    const submissions = createFormSubmissionsService({
      forms,
      submissions: memorySubmissions(),
    });
    const slug = (await forms.get(ORG, created.id))?.slug ?? "";

    const refusal = await submissions
      .unlockWithPassword(ORG, slug, "the-wrong-one")
      .then(() => null)
      .catch((cause: Error) => cause);
    expect(refusal).not.toBeNull();
    expect(refusal?.message).toBe("that password is not correct");
    expect(refusal?.message).not.toContain("the-wrong-one");
    expect(JSON.stringify(refusal)).not.toContain("the-wrong-one");
  });
});
