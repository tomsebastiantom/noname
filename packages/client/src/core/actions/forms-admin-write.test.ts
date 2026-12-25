import type { FormDefinitionDto, FormSubmissionPageDto } from "@noname/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";
import { type LogicDraft, saveBody } from "../components/forms/logic-model";
import { FORM_ID_MISSING, formsAdminActions } from "./forms-admin";

/**
 * The forms panel's write path — what Save and Publish actually send (walk-b DEF-WB-2/3), and the retention window's
 * "nothing changed, so nothing is written" guard (walk-b DEF-WB-1).
 *
 * These are wire tests with `fetch` stubbed: the component cannot be rendered in this package (no DOM and no
 * `@json-render/react` provider), so the behaviours that broke live only exist at this boundary. The bodies are built
 * with `saveBody` — the same builder `FormsAdmin` calls — so the whole chain from the editor's draft to the request URL
 * is covered, not just the handler in isolation.
 */

const STATE = ADMIN_STATE.forms;

const DEFINITION: FormDefinitionDto = {
  title: "Spring workshop",
  description: null,
  fields: [
    { key: "full_name", type: "text", label: "Full name" },
    { key: "email", type: "email", label: "Email", required: true },
    {
      key: "consent",
      type: "consent",
      label: "I agree to be contacted by email.",
      consent: { purpose: "marketing", version: "v1" },
    },
  ],
  settings: {},
  steps: [],
  endings: [],
  computed: [],
  logicTests: [],
};

/** The same form with a saved 120-day window — the value walk-b found an untouched Save clearing. */
const WITH_WINDOW: FormDefinitionDto = { ...DEFINITION, settings: { retentionDays: 120 } };

const ROW = {
  id: "form-1",
  slug: "spring-workshop",
  status: "draft" as const,
  revision: 0,
  definition: DEFINITION,
  updatedAt: "2026-12-05T12:00:00.000Z",
};

const PAGE: FormSubmissionPageDto = {
  items: [],
  nextCursor: null,
  counts: { total: 0, submitted: 0, partial: 0, awaiting_payment: 0, paid: 0, spam: 0 },
  retention: {
    rows: 0,
    archived: 0,
    oldestAt: null,
    nextPurgeAt: null,
    retentionDays: 120,
  },
  definitions: {},
};

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

function stubWire(definition: FormDefinitionDto = DEFINITION): Call[] {
  const row = { ...ROW, definition };
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const call: Call = {
        url: String(url),
        method: (init.method ?? "GET").toUpperCase(),
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      // Order matters: the submissions read shares the form's URL prefix.
      let data: unknown = row;
      if (call.method === "GET" && call.url === "/api/forms")
        data = { items: [row], nextCursor: null };
      else if (call.method === "GET" && call.url.includes("/submissions")) data = PAGE;
      return new Response(JSON.stringify({ data }), { status: 200 });
    }),
  );
  return calls;
}

/** The editor's draft for the row the panel opened — the object `FormsAdmin` hands to `saveBody`. */
function draftOf(id = "form-1"): LogicDraft {
  return {
    id,
    baseHash: "a".repeat(64),
    title: DEFINITION.title,
    description: "",
    fields: DEFINITION.fields,
    settings: {},
    steps: [],
    endings: [],
    computed: [],
    logicTests: [],
  };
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

function errorText(state: Record<string, unknown>): string {
  const error = state[STATE.error];
  expect(error).toBeTruthy();
  return String(error);
}

beforeEach(() => {
  // apiHeaders() reads the browser session storage; give the node test environment one.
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

describe("saveFormAdmin", () => {
  it("addresses the PUT by the id the panel's body carries (the draft's, through `saveBody`)", async () => {
    const calls = stubWire();
    const { state, setState } = harness();

    // Exactly the panel path: the draft the editor renders → saveBody → the action. On the parent this PUT went to
    // `/api/forms/` (the empty id, a 404), which is the defect this test was written to fail on.
    await formsAdminActions.saveFormAdmin(saveBody(draftOf()), setState);

    expect(calls[0]).toMatchObject({ method: "PUT", url: "/api/forms/form-1" });
    expect(calls[0]?.body).toMatchObject({
      title: "Spring workshop",
      baseHash: "a".repeat(64),
    });
    expect(state[STATE.notice]).toBe("saved");
  });

  it("refuses a save with no id loudly instead of PUTting /api/forms/ (DEF-WB-2/3)", async () => {
    const calls = stubWire();
    const { state, setState } = harness();

    await formsAdminActions.saveFormAdmin({ ...DEFINITION }, setState);

    // Exactly the shipped bug: an empty id produced `/api/forms/`, a 404 the operator could not interpret.
    expect(calls).toHaveLength(0);
    expect(errorText(state)).toContain(FORM_ID_MISSING);
    expect(errorText(state)).toContain("save");
    expect(state[STATE.notice]).toBeNull();
  });
});

describe("publishFormAdmin", () => {
  it("saves the draft and publishes it, both addressed by the body's id", async () => {
    const calls = stubWire();
    const { state, setState } = harness();

    // The same panel path. On the parent the handler returned silently: no request at all, no error, nothing published.
    await formsAdminActions.publishFormAdmin(saveBody(draftOf()), setState);

    expect(calls[0]).toMatchObject({ method: "PUT", url: "/api/forms/form-1" });
    expect(calls[0]?.body).toMatchObject({ baseHash: "a".repeat(64) });
    expect(calls[1]).toMatchObject({ method: "POST", url: "/api/forms/form-1/publish" });
    expect(state[STATE.notice]).toBe("published");
  });

  it("publishes a list row without a save when no draft is supplied", async () => {
    const calls = stubWire();
    const { setState } = harness();

    await formsAdminActions.publishFormAdmin({ id: "form-1" }, setState);

    // A list row has no draft to save first: exactly one POST, and the reload that follows it.
    expect(calls.filter((call) => call.method === "PUT")).toHaveLength(0);
    expect(calls[0]).toMatchObject({ method: "POST", url: "/api/forms/form-1/publish" });
  });

  it("refuses a publish with no id loudly — the click is not a silent no-op (DEF-WB-3)", async () => {
    const calls = stubWire();
    const { state, setState } = harness();

    await formsAdminActions.publishFormAdmin({ ...DEFINITION }, setState);

    expect(calls).toHaveLength(0);
    expect(errorText(state)).toContain(FORM_ID_MISSING);
    expect(errorText(state)).toContain("publish");
    expect(state[STATE.notice]).toBeNull();
  });
});

describe("saveFormRetentionAdmin", () => {
  function patchCalls(calls: Call[]): Call[] {
    return calls.filter((call) => call.method === "PATCH");
  }

  it("writes a changed window with the stored row's digest", async () => {
    const calls = stubWire(WITH_WINDOW);
    const { state, setState } = harness();

    await formsAdminActions.saveFormRetentionAdmin({ formId: "form-1", days: 90 }, setState);

    const patch = patchCalls(calls);
    expect(patch).toHaveLength(1);
    expect(patch[0]?.url).toBe("/api/forms/form-1/settings");
    expect(patch[0]?.body).toMatchObject({ retentionDays: 90 });
    expect(typeof patch[0]?.body?.baseHash).toBe("string");
    expect(state[STATE.retentionSaved]).toBe(true);
  });

  it("does not write an unchanged window — the patch that cleared a saved 120 days (DEF-WB-1)", async () => {
    const calls = stubWire(WITH_WINDOW);
    const { state, setState } = harness();

    await formsAdminActions.saveFormRetentionAdmin({ formId: "form-1", days: 120 }, setState);

    // `{ retentionDays: null }` is RFC 7396's delete, so re-sending an unchanged state was a destructive write. It is
    // not sent at all; the reads that follow are how a stale panel is corrected.
    expect(patchCalls(calls)).toHaveLength(0);
    expect(calls.some((call) => call.method === "GET" && call.url === "/api/forms/form-1")).toBe(
      true,
    );
    // And no "saved" claim for a write that did not happen.
    expect(state[STATE.retentionSaved]).toBeFalsy();
  });

  it("still sends an explicit clear (null) when the operator empties the box", async () => {
    const calls = stubWire(WITH_WINDOW);
    const { setState } = harness();

    await formsAdminActions.saveFormRetentionAdmin({ formId: "form-1", days: null }, setState);

    const patch = patchCalls(calls);
    expect(patch).toHaveLength(1);
    expect(patch[0]?.body).toMatchObject({ retentionDays: null });
  });
});
