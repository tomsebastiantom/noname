import { describe, expect, it } from "vitest";
import {
  adminMfaGate,
  createAdminShellRevalidation,
  handlePanelSpecResponse,
  isAbortError,
  panelLoadInvalidatesAdminCaches,
  prefetchFailureMessage,
  sessionPermissionFingerprint,
} from "./use-app-page-loader";

describe("admin MFA gate", () => {
  const base = { requireMfaForAdmin: true };

  it("allows a known-enrolled admin and sends an explicit non-enrolled admin to enrollment", () => {
    expect(adminMfaGate({ ...base, mfaEnrolled: true })).toBe("allow");
    expect(adminMfaGate({ ...base, mfaEnrolled: false })).toBe("enroll");
  });

  it("fails closed to unknown for an unverified factors read, never to enrollment", () => {
    expect(adminMfaGate({ ...base, mfaEnrolled: null })).toBe("unknown");
  });

  it("does not gate an admin when the tenant does not require MFA", () => {
    expect(adminMfaGate({ requireMfaForAdmin: false, mfaEnrolled: null })).toBe("allow");
  });
});

/**
 * AUTH-05 remainder: the live walk rendered `Error: signal is aborted without reason` as the login page.
 *
 * The budget firing is correct; showing the DOMException to a user is not. These pin the classification and the message, which is the part that
 * leaked, without needing a browser.
 */
describe("prefetch abort handling", () => {
  it("recognises an aborted fetch by name", () => {
    expect(isAbortError(new DOMException("signal is aborted without reason", "AbortError"))).toBe(
      true,
    );
  });

  it("recognises an abort by message when it is a plain Error", () => {
    expect(isAbortError(new Error("The operation was aborted"))).toBe(true);
  });

  it("does not swallow a real failure", () => {
    expect(isAbortError(new Error("HTTP 500"))).toBe(false);
    expect(prefetchFailureMessage(new Error("HTTP 500"))).toBeNull();
  });

  it("replaces the abort message with something actionable", () => {
    const message = prefetchFailureMessage(
      new DOMException("signal is aborted without reason", "AbortError"),
    );

    expect(message).toBe("This page took too long to load. Reload to try again.");
    expect(message).not.toMatch(/aborted/i);
  });
});

/**
 * The admin shell and every panel spec are cached for the SPA lifetime (`adminShellCacheRef`, `adminPanelCache`). A role
 * change therefore left the old nav in place until a hard reload (ADMIN-ACCESS §2.3). The loader records a **permission
 * fingerprint** of each session it reads; a different fingerprint means the cached shell belongs to another authority
 * and must be dropped before the next page renders.
 */
const SESSION = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["editor"],
  permissions: ["content:draft_write", "page:draft_write"],
  email: "editor@example.com",
  displayName: "Ed Editor",
  avatarVisibility: "team" as const,
  expiresAt: 1_800_000_000_000,
};

describe("admin shell cache invalidation", () => {
  it("fingerprints identity, roles and permissions independently of their order", () => {
    const reordered = { ...SESSION, permissions: ["page:draft_write", "content:draft_write"] };

    expect(sessionPermissionFingerprint(SESSION)).toBe(sessionPermissionFingerprint(reordered));
    expect(sessionPermissionFingerprint(SESSION)).toBe(
      sessionPermissionFingerprint({ ...SESSION }),
    );
  });

  it("changes the fingerprint when a role or permission changes", () => {
    const demoted = { ...SESSION, roles: ["customer"], permissions: [] };

    expect(sessionPermissionFingerprint(demoted)).not.toBe(sessionPermissionFingerprint(SESSION));
    expect(sessionPermissionFingerprint({ ...SESSION, roles: ["admin"] })).not.toBe(
      sessionPermissionFingerprint(SESSION),
    );
    expect(sessionPermissionFingerprint({ ...SESSION, userId: "user-2" })).not.toBe(
      sessionPermissionFingerprint(SESSION),
    );
  });

  it("does not invalidate on the first observation — nothing is cached yet", () => {
    const revalidation = createAdminShellRevalidation();

    expect(revalidation.observe(SESSION)).toBe(false);
    expect(revalidation.observe(SESSION)).toBe(false);
  });

  it("invalidates when the next read reports a different permission set", () => {
    const revalidation = createAdminShellRevalidation();
    revalidation.observe(SESSION);

    expect(revalidation.observe({ ...SESSION, roles: ["customer"], permissions: [] })).toBe(true);
    // And only once: the new fingerprint becomes the baseline.
    expect(revalidation.observe({ ...SESSION, roles: ["customer"], permissions: [] })).toBe(false);
  });

  it("starts over after login/logout, so a re-login into the same identity is still a fresh shell", () => {
    const revalidation = createAdminShellRevalidation();
    revalidation.observe(SESSION);
    revalidation.reset();

    expect(revalidation.observe(SESSION)).toBe(false);
    expect(revalidation.observe({ ...SESSION, permissions: ["flags:write"] })).toBe(true);
  });

  it("drops the cache on a 401/403 from a panel load, and not on a transient 500", () => {
    expect(panelLoadInvalidatesAdminCaches(401)).toBe(true);
    expect(panelLoadInvalidatesAdminCaches(403)).toBe(true);
    expect(panelLoadInvalidatesAdminCaches(500)).toBe(false);
    expect(panelLoadInvalidatesAdminCaches(200)).toBe(false);
  });

  it("applies the same 401/403 handling to the once-retried aborted request", () => {
    // The aborted-budget retry used to re-fetch and only check `res.ok`, so a 401 there skipped the session reset and a
    // 403 skipped the shell invalidation — the two paths disagreed about what a panel-load failure means.
    const calls: string[] = [];
    const effects = {
      dropCaches: () => calls.push("drop"),
      reset: () => calls.push("reset"),
      onUnauthorized: () => calls.push("login"),
    };

    handlePanelSpecResponse(401, effects);
    expect(calls).toEqual(["reset", "drop", "login"]);

    calls.length = 0;
    handlePanelSpecResponse(403, effects);
    expect(calls).toEqual(["drop"]);

    calls.length = 0;
    handlePanelSpecResponse(500, effects);
    expect(calls).toEqual([]);

    calls.length = 0;
    handlePanelSpecResponse(200, effects);
    expect(calls).toEqual([]);
  });
});
