import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";
import { formsAdminActions, resetFormsAdminPagersForTests } from "./forms-admin";

/**
 * Review-fix regressions for the forms/submissions pagers.
 *
 * Parent failures these pin:
 * - `FormsAdmin.nextFormsPage` / `nextSubmissionsPage` pushed the cursor into history before the request
 *   succeeded, so a failed Next left a ghost history entry and Previous pointed at a page never shown.
 * - `loadForms` cleared rows/nextCursor/history on ANY error, including a failed reload after a successful write.
 * - submissions had a local cursor stack with no generation guard: a slow response for the old filter painted
 *   into the new filter's view.
 */

const STATE = ADMIN_STATE.forms;
const FORM_ID = "form-1";

const DEFINITION = {
  title: "Spring workshop",
  description: null,
  fields: [{ key: "email", type: "email" as const, label: "Email" }],
  settings: {},
  steps: [],
  endings: [],
  computed: [],
  logicTests: [],
};

function formRow(id = FORM_ID) {
  return {
    id,
    slug: `slug-${id}`,
    status: "draft" as const,
    revision: 0,
    definition: DEFINITION,
    updatedAt: "2026-12-16T12:00:00.000Z",
  };
}

function submissionRow(id: string, formId = FORM_ID) {
  return {
    id,
    formId,
    formVersion: 1,
    status: "submitted" as const,
    createdAt: "2026-12-16T12:00:00.000Z",
    data: { email: "a@example.com" },
    consentVersion: null,
    clientKey: null,
    tags: [],
  };
}

function submissionPage(
  items: ReturnType<typeof submissionRow>[],
  nextCursor: string | null = null,
) {
  return {
    items,
    nextCursor,
    counts: {
      total: items.length,
      submitted: items.length,
      partial: 0,
      spam: 0,
      awaiting_payment: 0,
      paid: 0,
    },
    retention: {
      rows: items.length,
      archived: 0,
      oldestAt: null,
      nextPurgeAt: null,
      retentionDays: 120,
    },
    definitions: {},
  };
}

function json(data: unknown): Response {
  return new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function deferred<T>() {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve: resolve as (value: T) => void };
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

beforeEach(() => {
  resetFormsAdminPagersForTests();
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(
  handler: (url: string, init: RequestInit) => Promise<Response> | Response,
): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => handler(String(url), init)),
  );
}

function loadEmptyLocales(url: string): Response | null {
  return url.includes("tenants_settings") ? json({ locales: ["en-US"] }) : null;
}

describe("forms list pagination", () => {
  it("does not add history when Next fails, and keeps the current page", async () => {
    let listCalls = 0;
    stubFetch((url, init) => {
      const locales = loadEmptyLocales(url);
      if (locales) return locales;
      if ((init.method ?? "GET") === "GET" && url.startsWith("/api/forms")) {
        listCalls += 1;
        return listCalls === 1
          ? json({ items: [formRow()], nextCursor: "cursor-2" })
          : Promise.reject(new Error("network down"));
      }
      return json(formRow());
    });
    const { state, setState } = harness();
    await formsAdminActions.loadFormsAdmin({}, setState);
    expect(state[STATE.listCursors]).toEqual([null]);

    await formsAdminActions.nextFormsPage({}, setState);

    expect(state[STATE.list]).toEqual([formRow()]);
    expect(state[STATE.listNextCursor]).toBe("cursor-2");
    expect(state[STATE.listCursors]).toEqual([null]);
    expect(state[STATE.listError]).toBeTruthy();
    expect(listCalls).toBe(2);
  });

  it("keeps rows, nextCursor and history when the reload after a successful write fails", async () => {
    const first = formRow("form-1");
    const second = formRow("form-2");
    let listCalls = 0;
    stubFetch((url, init) => {
      const locales = loadEmptyLocales(url);
      if (locales) return locales;
      const method = (init.method ?? "GET").toUpperCase();
      if (method === "POST" && url === "/api/forms/form-1/publish") return json(first);
      if (method === "GET" && url.startsWith("/api/forms")) {
        listCalls += 1;
        if (listCalls === 1) return json({ items: [first], nextCursor: "cursor-2" });
        if (listCalls === 2) return json({ items: [second], nextCursor: "cursor-3" });
        return Promise.reject(new Error("reload failed"));
      }
      return json(first);
    });
    const { state, setState } = harness();
    await formsAdminActions.loadFormsAdmin({}, setState);
    await formsAdminActions.nextFormsPage({}, setState);
    expect(state[STATE.listCursors]).toEqual([null, "cursor-2"]);
    expect(state[STATE.list]).toEqual([second]);

    await formsAdminActions.publishFormAdmin({ id: "form-1" }, setState);

    expect(state[STATE.list]).toEqual([second]);
    expect(state[STATE.listNextCursor]).toBe("cursor-3");
    expect(state[STATE.listCursors]).toEqual([null, "cursor-2"]);
    expect(state[STATE.listError]).toBeTruthy();
  });
});

describe("form submissions pagination", () => {
  it("ignores a stale response for the old filter after the filter changed", async () => {
    const oldResponse = deferred<Response>();
    stubFetch((url) => {
      const locales = loadEmptyLocales(url);
      if (locales) return locales;
      if (url.includes("q=new")) return json(submissionPage([submissionRow("new-row")]));
      if (url.includes("q=old")) return oldResponse.promise;
      return json(submissionPage([]));
    });
    const { state, setState } = harness();

    const staleLoad = formsAdminActions.loadFormSubmissionsAdmin(
      { formId: FORM_ID, q: "old" },
      setState,
    );
    await formsAdminActions.loadFormSubmissionsAdmin({ formId: FORM_ID, q: "new" }, setState);
    expect((state[STATE.submissions] as { items: unknown[] }).items).toEqual([
      submissionRow("new-row"),
    ]);

    oldResponse.resolve(json(submissionPage([submissionRow("old-row")], "old-cursor")));
    await staleLoad;

    expect((state[STATE.submissions] as { items: unknown[] }).items).toEqual([
      submissionRow("new-row"),
    ]);
    expect((state[STATE.submissions] as { nextCursor: string | null }).nextCursor).toBeNull();
    expect(state[STATE.submissionsCursors]).toEqual([null]);
  });

  it("does not add history when submissions Next fails, and keeps rows/nextCursor", async () => {
    let calls = 0;
    stubFetch((url) => {
      calls += 1;
      if (url.includes("cursor=cursor-2")) return Promise.reject(new Error("network down"));
      return json(submissionPage([submissionRow("s1")], "cursor-2"));
    });
    const { state, setState } = harness();
    await formsAdminActions.loadFormSubmissionsAdmin({ formId: FORM_ID }, setState);

    await formsAdminActions.nextFormSubmissionsPage({}, setState);

    expect(calls).toBe(2);
    expect((state[STATE.submissions] as { items: unknown[] }).items).toEqual([submissionRow("s1")]);
    expect((state[STATE.submissions] as { nextCursor: string | null }).nextCursor).toBe("cursor-2");
    expect(state[STATE.submissionsCursors]).toEqual([null]);
    expect(state[STATE.submissionsError]).toBeTruthy();
  });
});
