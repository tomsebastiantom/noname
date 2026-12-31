// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as sessionModule from "./session";

function clearCookies() {
  for (const name of ["__Host-nn_csrf", "__Host-nn_session", "access_token"]) {
    document.cookie = `${name}=; Path=/; Max-Age=0`;
  }
}

beforeEach(() => {
  clearCookies();
  sessionStorage.clear();
  localStorage.clear();
  sessionModule.clearSession();
});

afterEach(() => {
  clearCookies();
  sessionStorage.clear();
  localStorage.clear();
  sessionModule.clearSession();
});

describe("cookie-native browser session helpers", () => {
  it("does not read legacy sessionStorage/localStorage tokens or a JS access_token cookie", () => {
    sessionStorage.setItem("noname:access_token", "legacy-session-token");
    localStorage.setItem("noname:access_token", "legacy-local-token");
    document.cookie = "access_token=legacy-cookie-token; Path=/";

    expect(sessionModule.sessionUserId()).toBeNull();
    expect(sessionModule.sessionUserEmail()).toBeNull();
    expect(sessionModule.hasSessionHint()).toBe(false);
    expect(sessionModule.apiHeaders()).toEqual({});
  });

  it("exposes no token-writing, token-reading or token-hydrating helpers", () => {
    expect("setSessionToken" in sessionModule).toBe(false);
    expect("getAccessToken" in sessionModule).toBe(false);
    expect("hydrateTokenFromCookie" in sessionModule).toBe(false);
    expect("setSessionCookie" in sessionModule).toBe(false);
  });

  it("uses the readable __Host-nn_csrf companion as the CSRF header and session hint", () => {
    document.cookie = "__Host-nn_csrf=csrf-123; Path=/; Secure";
    expect(sessionModule.hasSessionHint()).toBe(true);
    expect(sessionModule.csrfToken()).toBe("csrf-123");
    expect(sessionModule.apiHeaders()).toEqual({ "x-csrf-token": "csrf-123" });
    expect(new Headers(sessionModule.apiHeaders()).has("Authorization")).toBe(false);
  });

  it("keeps identity in memory from the last /session answer, not in storage", () => {
    sessionModule.recordSessionIdentity({
      userId: "user-1",
      email: "ada@example.com",
      displayName: "Ada Admin",
    });
    expect(sessionModule.sessionUserId()).toBe("user-1");
    expect(sessionModule.sessionUserEmail()).toBe("ada@example.com");
    expect(sessionModule.sessionDisplayName()).toBe("Ada Admin");
    expect(sessionStorage.getItem("noname:email")).toBeNull();
    expect(sessionStorage.getItem("noname:display_name")).toBeNull();
    expect(sessionStorage.getItem("noname:access_token")).toBeNull();

    sessionModule.clearSession();
    expect(sessionModule.sessionUserId()).toBeNull();
    expect(sessionModule.sessionUserEmail()).toBeNull();
  });
});
