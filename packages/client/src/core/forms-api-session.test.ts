import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormSubmissionError, submitPublicForm, unlockFormPassword } from "./forms-api";
import { clearPublishableKey, setPublishableKey } from "./publishable-key";

const REFRESH_PATH = "/api/auth/session/refresh";

function json(data: unknown, status = 200) {
  return Response.json(data, { status });
}

const assign = vi.fn();

beforeEach(() => {
  clearPublishableKey();
  setPublishableKey("pk_1");
  vi.stubGlobal("window", {
    location: { hostname: "yogastore.localhost", origin: "http://yogastore.localhost", assign },
  });
  vi.stubGlobal("document", { cookie: "__Host-nn_csrf=forms-csrf" });
  vi.stubGlobal("navigator", {
    locks: { request: (_name: string, work: () => Promise<unknown>) => Promise.resolve(work()) },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  assign.mockReset();
  clearPublishableKey();
});

const input = {
  formId: "form-1",
  formVersion: 1,
  answers: { email: "a@b.c" },
  control: { honeypot: "", elapsedMs: 1200, clientKey: "client-key-1" },
};

describe("forms direct fetch session recovery", () => {
  it("refreshes once and retries the capability call after a retryable near-expiry 401", async () => {
    let capabilityCalls = 0;
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (resource: RequestInfo | URL, init?: RequestInit) => {
      const url = String(resource);
      if (url === REFRESH_PATH) {
        refreshCalls += 1;
        expect(new Headers(init?.headers).get("x-csrf-token")).toBe("forms-csrf");
        return json({ data: { refreshed: true } });
      }
      capabilityCalls += 1;
      if (capabilityCalls === 1) {
        return json({ error: "Session refresh required", code: "session_refresh_required" }, 401);
      }
      return json({
        data: { submissionId: "s1", status: "submitted", ending: null, computed: {} },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(submitPublicForm(input)).resolves.toEqual({
      submissionId: "s1",
      status: "submitted",
      ending: null,
      computed: {},
    });
    expect(capabilityCalls).toBe(2);
    expect(refreshCalls).toBe(1);
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/capabilities/forms.submit",
      REFRESH_PATH,
      "/api/capabilities/forms.submit",
    ]);
    for (const call of fetchMock.mock.calls) {
      expect(new Headers((call[1] as RequestInit).headers).has("Authorization")).toBe(false);
    }
    expect(assign).not.toHaveBeenCalled();
  });

  it("does not refresh a wrong-password 401 on the public form unlock route", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) =>
      json({ error: "Wrong form password", code: "FORM_PASSWORD_INVALID" }, 401),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(unlockFormPassword("yogastore", "wrong")).rejects.toBeInstanceOf(
      FormSubmissionError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some((call) => String(call[0]) === REFRESH_PATH)).toBe(false);
  });
});
