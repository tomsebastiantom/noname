import { formPageLabels } from "@noname/layout-defaults";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `FormBlock`'s presentation wiring, rendered to static markup.
 *
 * The model's navigation decisions are tested in `distribution-model.test.ts`; what this file pins is the part that was
 * invisible before — which mode the component believes it is in, and the popup's Close button. The effects themselves
 * (postMessage / `location.assign`) cannot run under `renderToStaticMarkup`, so the redirect *receiver* is pinned where
 * it actually lives: in the iframe snippet (`http/snippets.test.ts`).
 */

const state = new Map<string, unknown>();

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: vi.fn() }),
  useStateStore: () => ({ set: vi.fn() }),
  useStateValue: (path: string) => state.get(path),
}));
vi.mock("./MountAction", () => ({ useMountAction: () => {} }));

const { FormBlock } = await import("./FormBlock");
const { FORM_STATE } = await import("../forms-state");

const props = {
  ...formPageLabels,
  submitLabel: "Send",
  submittingLabel: "Sending…",
  successMessage: "Thanks",
  errorMessage: "Something went wrong",
  loadingLabel: "Loading…",
  unavailableMessage: "Unavailable",
  closedMessage: "Closed",
  formSlug: null,
  slugFromPath: false,
  honeypotName: null,
};

const definition = {
  title: "Spring intake",
  fields: [{ key: "email", type: "email" as const, label: "Email", required: true }],
};

function render(): string {
  return renderToStaticMarkup(<FormBlock props={props} emit={() => {}} />);
}

beforeEach(() => {
  state.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FormBlock presentation", () => {
  it("renders the loading, closed and error states from the render state", () => {
    expect(render()).toContain("Loading…");

    state.set(FORM_STATE.render, { status: "closed", message: "We are closed" });
    expect(render()).toContain("We are closed");

    state.set(FORM_STATE.render, { status: "error", message: "Broken" });
    expect(render()).toContain("Broken");
  });

  it("marks the canonical page as the page mode", () => {
    vi.stubGlobal("window", { location: { search: "", pathname: "/f/spring-intake" } });
    state.set(FORM_STATE.render, {
      status: "ready",
      formId: "11111111-1111-4111-8111-111111111111",
      version: 2,
      definition,
    });
    const html = render();
    expect(html).toContain('data-form-mode="page"');
    expect(html).not.toContain(">Close<");
  });

  it("marks an embed as embed, with no Close button (an iframe cannot close itself)", () => {
    vi.stubGlobal("window", { location: { search: "?mode=embed", pathname: "/f/spring-intake" } });
    state.set(FORM_STATE.render, {
      status: "ready",
      formId: "11111111-1111-4111-8111-111111111111",
      version: 2,
      definition,
    });
    const html = render();
    expect(html).toContain('data-form-mode="embed"');
    expect(html).not.toContain(">Close<");
  });

  it("offers Close in the popup mode, on the success screen only", () => {
    vi.stubGlobal("window", { location: { search: "?mode=popup", pathname: "/f/spring-intake" } });
    state.set(FORM_STATE.render, {
      status: "ready",
      formId: "11111111-1111-4111-8111-111111111111",
      version: 2,
      definition,
    });
    // Before submitting there is nothing to close.
    expect(render()).not.toContain(">Close<");

    state.set(FORM_STATE.status, { status: "success", ending: null, computed: {} });
    const html = render();
    expect(html).toContain(">Close<");
    expect(html).toContain("Thanks");
  });

  it("treats an unknown mode as the canonical page, so a mistyped campaign URL cannot change behaviour", () => {
    vi.stubGlobal("window", {
      location: { search: "?mode=overlay", pathname: "/f/spring-intake" },
    });
    state.set(FORM_STATE.render, {
      status: "ready",
      formId: "11111111-1111-4111-8111-111111111111",
      version: 2,
      definition,
    });
    expect(render()).toContain('data-form-mode="page"');
  });
});
