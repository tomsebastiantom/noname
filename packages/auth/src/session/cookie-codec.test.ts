import { describe, expect, it } from "vitest";
import {
  buildSessionClearCookieHeaders,
  buildSessionSetCookieHeaders,
  decryptSessionCookie,
  encryptSessionCookieData,
  encodeSessionCookieChunks,
  hasSessionCookie,
  normalizeSessionHost,
  parseSessionCookieKeys,
  readCsrfCookie,
  readSessionCookieHeader,
  SESSION_COOKIE_NAME,
  SESSION_CSRF_COOKIE_NAME,
  sessionCookieMaxAgeSeconds,
  type SessionKeyring,
  type SessionCookieData,
} from "./cookie-codec";
import {
  parsePositiveIntEnv,
  sessionAccessExpiresAt,
  sessionDeadlines,
  sessionDeadlineOf,
  sessionNeedsRefresh,
  sessionNeedsTouch,
  touchSession,
} from "./policy";

function keyBytes(seed: number): Uint8Array {
  return new Uint8Array(32).fill(seed);
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCodePoint(byte);
  return btoa(binary);
}

const CURRENT_KID = "k-2026-12-31";
const PREVIOUS_KID = "k-2026-12-01";

function keyring(): SessionKeyring {
  return {
    current: { kid: CURRENT_KID, key: keyBytes(1) },
    previous: { kid: PREVIOUS_KID, key: keyBytes(2) },
  };
}

const NOW = 1_800_000_000_000;

function payload(overrides: Partial<SessionCookieData> = {}): SessionCookieData {
  const deadlines = sessionDeadlines({ now: NOW, idleSeconds: 43_200, absoluteSeconds: 604_800 });
  return {
    v: 1,
    kid: CURRENT_KID,
    uid: "user-1",
    orgId: "org-1",
    accessToken: "access-token-secret",
    accessExpiresAt: sessionAccessExpiresAt(NOW, 43_199),
    refreshToken: "refresh-token-secret",
    refreshExpiresAt: deadlines.refreshExpiresAt,
    absoluteExpiresAt: deadlines.absoluteExpiresAt,
    idleExpiresAt: deadlines.idleExpiresAt,
    lastSeenAt: NOW,
    csrf: "csrf-token-secret",
    ...overrides,
  };
}

describe("SESSION_COOKIE_KEYS configuration", () => {
  it("parses current and previous keys and requires 32-byte base64 material", () => {
    const raw = JSON.stringify({
      current: { kid: CURRENT_KID, key: base64(keyBytes(1)) },
      previous: { kid: PREVIOUS_KID, key: base64(keyBytes(2)) },
    });
    const parsed = parseSessionCookieKeys(raw);
    expect(parsed.current.kid).toBe(CURRENT_KID);
    expect(parsed.current.key).toHaveLength(32);
    expect(parsed.previous?.kid).toBe(PREVIOUS_KID);

    expect(() => parseSessionCookieKeys(undefined)).toThrow(/SESSION_COOKIE_KEYS is required/);
    expect(() => parseSessionCookieKeys("not-json")).toThrow(/valid JSON/);
    expect(() =>
      parseSessionCookieKeys(
        JSON.stringify({ current: { kid: CURRENT_KID, key: base64(new Uint8Array(16)) } }),
      ),
    ).toThrow(/32-byte/);
    expect(() =>
      parseSessionCookieKeys(
        JSON.stringify({
          current: { kid: CURRENT_KID, key: base64(keyBytes(1)) },
          previous: { kid: CURRENT_KID, key: base64(keyBytes(2)) },
        }),
      ),
    ).toThrow(/differ/);
  });
});

describe("encrypted session cookie codec", () => {
  it("round-trips a payload with the current key and keeps the refresh token unreadable in the value", async () => {
    const encrypted = await encryptSessionCookieData(payload(), keyring(), {
      host: "admin.example",
    });
    expect(encrypted).not.toContain("refresh-token-secret");
    expect(encrypted).not.toContain("access-token-secret");
    expect(encrypted).not.toContain("user-1");
    const decoded = await decryptSessionCookie(encrypted, keyring(), {
      host: "admin.example",
      now: NOW + 1_000,
    });
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.payload.uid).toBe("user-1");
      expect(decoded.payload.refreshToken).toBe("refresh-token-secret");
      expect(decoded.payload.kid).toBe(CURRENT_KID);
    }
  });

  it("rejects a cookie copied to another host through the AEAD associated data", async () => {
    const encrypted = await encryptSessionCookieData(payload(), keyring(), { host: "a.example" });
    const sameHost = await decryptSessionCookie(encrypted, keyring(), {
      host: "A.EXAMPLE",
      now: NOW,
    });
    expect(sameHost.ok).toBe(true);
    const otherHost = await decryptSessionCookie(encrypted, keyring(), {
      host: "b.example",
      now: NOW,
    });
    expect(otherHost).toEqual({ ok: false, reason: "auth_failed" });
  });

  it("rejects tampering with the ciphertext", async () => {
    const encrypted = await encryptSessionCookieData(payload(), keyring(), { host: "a.example" });
    const parts = encrypted.split(".");
    const ciphertext = parts[3] ?? "";
    const tampered = [...parts.slice(0, 3), `${ciphertext.slice(0, -2)}xx`].join(".");
    const decoded = await decryptSessionCookie(tampered, keyring(), {
      host: "a.example",
      now: NOW,
    });
    expect(decoded).toEqual({ ok: false, reason: "auth_failed" });
  });

  it("rejects an unknown key id", async () => {
    const encrypted = await encryptSessionCookieData(payload(), keyring(), { host: "a.example" });
    const [, , iv, ct] = encrypted.split(".");
    const foreign = [encrypted.split(".")[0], "unknown-kid", iv, ct].join(".");
    expect(await decryptSessionCookie(foreign, keyring(), { host: "a.example", now: NOW })).toEqual(
      {
        ok: false,
        reason: "unknown_kid",
      },
    );
  });

  it("decrypts with the previous key during rotation but always encrypts with the current key", async () => {
    const rotated: SessionKeyring = {
      current: { kid: CURRENT_KID, key: keyBytes(1) },
      previous: { kid: PREVIOUS_KID, key: keyBytes(2) },
    };
    const oldEncrypted = await encryptSessionCookieData(
      payload({ kid: PREVIOUS_KID }),
      { current: { kid: PREVIOUS_KID, key: keyBytes(2) } },
      { host: "a.example" },
    );
    const decoded = await decryptSessionCookie(oldEncrypted, rotated, {
      host: "a.example",
      now: NOW,
    });
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.payload.kid).toBe(PREVIOUS_KID);

    const reEncrypted = await encryptSessionCookieData(
      decoded.ok ? decoded.payload : payload(),
      rotated,
      {
        host: "a.example",
      },
    );
    expect(reEncrypted.split(".")[1]).toBe(CURRENT_KID);
  });

  it("rejects expired absolute, idle and refresh deadlines", async () => {
    const base = payload();
    const absoluteExpired = await encryptSessionCookieData(
      payload({ absoluteExpiresAt: NOW - 1 }),
      keyring(),
      { host: "a.example" },
    );
    expect(
      await decryptSessionCookie(absoluteExpired, keyring(), { host: "a.example", now: NOW }),
    ).toEqual({ ok: false, reason: "expired", detail: "absolute" });

    const idleExpired = await encryptSessionCookieData(
      payload({ idleExpiresAt: NOW - 1 }),
      keyring(),
      { host: "a.example" },
    );
    expect(
      await decryptSessionCookie(idleExpired, keyring(), { host: "a.example", now: NOW }),
    ).toEqual({ ok: false, reason: "expired", detail: "idle" });

    const refreshExpired = await encryptSessionCookieData(
      payload({
        refreshExpiresAt: base.absoluteExpiresAt,
        absoluteExpiresAt: base.absoluteExpiresAt + 10_000,
      }),
      keyring(),
      { host: "a.example" },
    );
    expect(
      await decryptSessionCookie(refreshExpired, keyring(), {
        host: "a.example",
        now: base.absoluteExpiresAt,
      }),
    ).toEqual({ ok: false, reason: "expired", detail: "refresh" });
  });

  it("rejects malformed envelopes", async () => {
    expect(
      await decryptSessionCookie("garbage", keyring(), { host: "a.example", now: NOW }),
    ).toEqual({
      ok: false,
      reason: "malformed",
    });
  });
});

describe("session cookie wire contract", () => {
  it("sets __Host-nn_session with HttpOnly, Secure, SameSite=Lax, Path=/ and no Domain, plus a readable CSRF cookie", async () => {
    const encrypted = await encryptSessionCookieData(payload(), keyring(), { host: "a.example" });
    const headers = buildSessionSetCookieHeaders(encrypted, 3600, "csrf-value");
    const session = headers[0] ?? "";
    expect(session).toMatch(/^__Host-nn_session=/);
    expect(session).toContain("Path=/");
    expect(session).toContain("HttpOnly");
    expect(session).toContain("Secure");
    expect(session).toContain("SameSite=Lax");
    expect(session).toContain("Max-Age=3600");
    expect(session).not.toMatch(/Domain=/i);

    const csrf = headers.find((header) => header.startsWith(`${SESSION_CSRF_COOKIE_NAME}=`)) ?? "";
    expect(csrf).toContain("csrf-value");
    expect(csrf).not.toContain("HttpOnly");
    expect(csrf).toContain("Secure");
    expect(csrf).toContain("SameSite=Lax");
    expect(csrf).not.toMatch(/Domain=/i);
  });

  it("clears base, CSRF and every numbered chunk presented by the browser", () => {
    const headers = buildSessionClearCookieHeaders(
      `__Host-nn_session=0.2.abc; __Host-nn_session_1=1.2.def; other=1`,
    );
    expect(headers).toHaveLength(3);
    for (const header of headers) {
      expect(header).toContain("Max-Age=0");
      expect(header).not.toMatch(/Domain=/i);
    }
    expect(headers.join("\n")).toContain(`__Host-nn_session_1=;`);
    expect(headers.join("\n")).toContain(`${SESSION_CSRF_COOKIE_NAME}=;`);
  });

  it("chunks a ciphertext longer than one cookie and reassembles it from the Cookie header", async () => {
    const bigToken = "x".repeat(7_000);
    const encrypted = await encryptSessionCookieData(
      payload({ accessToken: bigToken }),
      keyring(),
      {
        host: "a.example",
      },
    );
    const chunks = encodeSessionCookieChunks(encrypted);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.name).toBe(SESSION_COOKIE_NAME);
    expect(chunks[1]?.name).toBe(`${SESSION_COOKIE_NAME}_1`);
    const cookieHeader = chunks.map((chunk) => `${chunk.name}=${chunk.value}`).join("; ");
    expect(hasSessionCookie(cookieHeader)).toBe(true);
    const read = readSessionCookieHeader(cookieHeader);
    expect(read).toEqual({ kind: "ok", value: encrypted });
    const decoded = await decryptSessionCookie(
      read.kind === "ok" ? (read.value ?? "") : "",
      keyring(),
      {
        host: "a.example",
        now: NOW,
      },
    );
    expect(decoded.ok).toBe(true);
  });

  it("reports a missing chunk as malformed and reads the single-chunk form", async () => {
    const encrypted = await encryptSessionCookieData(payload(), keyring(), { host: "a.example" });
    const base = encodeSessionCookieChunks(encrypted)[0];
    expect(base).toBeDefined();
    const single = `__Host-nn_session=${base?.value}`;
    expect(readSessionCookieHeader(single)).toEqual({ kind: "ok", value: encrypted });
    expect(readSessionCookieHeader("other=1")).toEqual({ kind: "none" });
    expect(readSessionCookieHeader("__Host-nn_session=0.2.abc")).toMatchObject({
      kind: "malformed",
    });
    expect(hasSessionCookie("other=1")).toBe(false);
    expect(readCsrfCookie("__Host-nn_csrf=token; other=1")).toBe("token");
  });

  it("clears leftover numbered chunks when reissuing a smaller cookie", async () => {
    const encrypted = await encryptSessionCookieData(payload(), keyring(), { host: "a.example" });
    const headers = buildSessionSetCookieHeaders(
      encrypted,
      600,
      "csrf",
      "__Host-nn_session=0.3.abc; __Host-nn_session_1=1.3.def; __Host-nn_session_2=2.3.ghi",
    );
    const cleared = headers.filter((header) => header.includes("Max-Age=0"));
    expect(cleared.map((header) => header.split("=")[0]).sort()).toEqual([
      "__Host-nn_session_1",
      "__Host-nn_session_2",
    ]);
  });

  it("normalizes hosts and computes Max-Age from the nearest deadline", async () => {
    expect(normalizeSessionHost("  Admin.Example:5173 ")).toBe("admin.example:5173");
    expect(() => normalizeSessionHost("")).toThrow(/required/);
    const key = payload();
    expect(sessionCookieMaxAgeSeconds(key, NOW)).toBe(43_200);
  });
});

describe("session policy", () => {
  it("slides idle activity but never extends the absolute deadline", () => {
    const start = payload();
    const touched = touchSession(start, NOW + 60_000);
    expect(touched.absoluteExpiresAt).toBe(start.absoluteExpiresAt);
    expect(touched.idleExpiresAt).toBe(NOW + 43_200_000 + 60_000);
    const nearAbsolute = touchSession(start, start.absoluteExpiresAt - 1_000);
    expect(nearAbsolute.idleExpiresAt).toBe(start.absoluteExpiresAt);
  });

  it("flags refresh near expiry and touch after the interval", () => {
    const now = NOW + 43_199_000;
    expect(sessionNeedsRefresh(payload(), now, 120_000)).toBe(true);
    expect(sessionNeedsRefresh(payload(), NOW, 120_000)).toBe(false);
    expect(sessionNeedsTouch(payload(), NOW + 299_999, 300_000)).toBe(false);
    expect(sessionNeedsTouch(payload(), NOW + 300_000, 300_000)).toBe(true);
  });

  it("uses one strict positive-integer env parser and fails closed on bad values", () => {
    expect(parsePositiveIntEnv(undefined, 120, "X")).toBe(120);
    expect(parsePositiveIntEnv("  ", 120, "X")).toBe(120);
    expect(parsePositiveIntEnv("300", 120, "X")).toBe(300);
    for (const bad of ["0", "-1", "12abc", "1.5", "1e3"]) {
      expect(() => parsePositiveIntEnv(bad, 120, "X")).toThrow(/positive whole number/);
    }
    expect(sessionDeadlineOf(payload())).toBe(NOW + 43_200_000);
  });
});
