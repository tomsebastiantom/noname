import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormSubmissionError, submitPublicForm } from "./forms-api";
import { clearPublishableKey, setPublishableKey } from "./publishable-key";

/**
 * (c) in docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md: a stale publishable key must be refetched once and
 * the call retried — and it must never bounce an anonymous visitor to /login.
 */

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const assign = vi.fn();

beforeEach(() => {
  clearPublishableKey();
  vi.stubGlobal("window", { location: { hostname: "yogastore.localhost", assign } });
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  assign.mockReset();
});

const input = {
  formId: "form-1",
  formVersion: 1,
  answers: { email: "a@b.c" },
  control: { honeypot: "", elapsedMs: 1200, clientKey: "client-key-1" },
};

describe("anonymous capability calls", () => {
  it("refetches the boot document once and retries after a 401", async () => {
    setPublishableKey("pk_old");
    const seen: Array<string | null> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (resource, init) => {
      const url = String(resource);
      if (url.includes("/bootstrap")) {
        return json({
          data: {
            publishableKey: "pk_new",
            platform: { version: "0.0.1", hash: "test" },
            extensions: ["commerce"],
          },
        });
      }
      seen.push(new Headers(init?.headers).get("x-publishable-key"));
      return seen.length === 1
        ? json({ error: "Authentication required" }, 401)
        : json({
            data: { submissionId: "s1", status: "submitted", ending: null, computed: {} },
          });
    });

    await expect(submitPublicForm(input)).resolves.toEqual({
      submissionId: "s1",
      status: "submitted",
      ending: null,
      computed: {},
    });
    expect(seen).toEqual(["pk_old", "pk_new"]);
    // A 401 on a public call is a rotated key, not a session problem.
    expect(assign).not.toHaveBeenCalled();
  });

  it("surfaces the server's refusal code so the renderer can offer a reload", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      json(
        {
          error:
            "this form changed since it was opened (hidden answers: startDate) — reload and try again",
          code: "HIDDEN_FIELD_ANSWERED",
          details: { fields: ["startDate"] },
        },
        400,
      ),
    );

    const error = await submitPublicForm(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FormSubmissionError);
    expect((error as FormSubmissionError).code).toBe("HIDDEN_FIELD_ANSWERED");
  });

  it("rejects a submit result that does not match the contract", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      json({ data: { submissionId: "s1", status: "submitted" } }),
    );

    await expect(submitPublicForm(input)).rejects.toBeInstanceOf(FormSubmissionError);
  });

  it("returns the server's authoritative ending and computed values", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      json({
        data: {
          submissionId: "s2",
          status: "submitted",
          ending: "tuition-track",
          computed: { deposit: 600 },
        },
      }),
    );

    await expect(submitPublicForm(input)).resolves.toMatchObject({
      ending: "tuition-track",
      computed: { deposit: 600 },
    });
  });

  it("does not loop: a second 401 is surfaced", async () => {
    setPublishableKey("pk_old");
    let calls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (resource) => {
      const url = String(resource);
      if (url.includes("/bootstrap")) {
        return json({
          data: {
            publishableKey: "pk_new",
            platform: { version: "0.0.1", hash: "test" },
            extensions: ["commerce"],
          },
        });
      }
      calls += 1;
      return json({ error: "Authentication required" }, 401);
    });

    await expect(submitPublicForm(input)).rejects.toThrow("Authentication required");
    expect(calls).toBe(2);
  });

  it("does not retry when no key was sent (nothing to refresh)", async () => {
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (resource) => {
      const url = String(resource);
      if (url.includes("/bootstrap")) return json({ data: { publishableKey: null } });
      calls += 1;
      return json({ error: "Authentication required" }, 401);
    });

    await expect(submitPublicForm(input)).rejects.toThrow("Authentication required");
    expect(calls).toBe(1);
  });
});
