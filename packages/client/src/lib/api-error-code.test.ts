import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiAuthError,
  ApiConflictError,
  ApiFailureError,
  apiFetchVoid,
  formatApiError,
  isAuthError,
} from "./api";

/** The node test environment has no session store: the transport only needs one that answers "no token". */
function stubBrowserDocument(): void {
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  vi.stubGlobal("document", { cookie: "" });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * CON-04: the envelope was a convention, and the client matched on the human message
 * (`msg.includes("Please sign in to edit")`) because most error bodies carried no code.
 */
describe("api errors carry a structured code", () => {
  it("marks an auth failure by its code, not its wording", () => {
    const fromCode = new ApiFailureError("anything at all", "UNAUTHORIZED", 401);

    expect(isAuthError(fromCode)).toBe(true);
    // The old text-based rule would have said "no" for this one.
    expect(isAuthError(new ApiAuthError("Session expired."))).toBe(true);
    expect(
      isAuthError(new ApiFailureError("Please sign in to edit this page", "FORBIDDEN", 403)),
    ).toBe(false);
  });

  it("keeps the code on conflict and generic failures", () => {
    expect(new ApiConflictError("revision is stale")).toMatchObject({
      code: "CONFLICT",
      status: 409,
    });
    expect(new ApiFailureError("boom", "INTERNAL_ERROR", 500)).toMatchObject({
      code: "INTERNAL_ERROR",
      status: 500,
    });
  });
});

/**
 * A 401 is two different things: a lost session, and a refused sign-in. The second carries the only
 * actionable reason the server has, so the client must read the envelope before it classifies the status.
 * Regression: a wrong password rendered "Please sign in to edit this page (admin@zitadel.localhost …)"
 * in the login form, which described neither the cause nor the fix.
 */
describe("a 401 keeps what the server said", () => {
  it("surfaces the refusal reason from the envelope, not the sign-in prompt", async () => {
    stubBrowserDocument();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: "Invalid email or password", code: "UNAUTHORIZED" }),
            {
              status: 401,
              headers: { "content-type": "application/json" },
            },
          ),
      ),
    );

    await expect(apiFetchVoid("/api/auth/yogastore/login", { method: "POST" })).rejects.toThrow(
      "Invalid email or password",
    );
  });

  it("falls back to neutral copy — never a demo account or a dev host — when the body is empty", async () => {
    stubBrowserDocument();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 401 })),
    );

    let thrown: unknown;
    try {
      await apiFetchVoid("/api/auth/yogastore/login", { method: "POST" });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(ApiAuthError);
    expect(isAuthError(thrown)).toBe(true);
    const message = thrown instanceof Error ? thrown.message : "";
    expect(message).not.toContain("admin@zitadel.localhost");
    expect(message).not.toContain("localhost:5173");
  });

  it("never renders tooling guidance — no dev port, no pnpm command — on any host", () => {
    // The old copy told a visitor to "run pnpm dev:stack" and named yogastore.localhost:5173. Dev guidance belongs
    // in the dev tooling and the docs; a bundle that ships to a store's visitors carries product copy only.
    for (const host of ["shop.example.com", "yogastore.localhost"]) {
      vi.stubGlobal("window", { location: { hostname: host } });
      const message = formatApiError(new TypeError("Failed to fetch"));
      expect(message).not.toContain("pnpm");
      expect(message).not.toContain("localhost");
      expect(message).toContain("Could not reach the server");
    }
  });
});
