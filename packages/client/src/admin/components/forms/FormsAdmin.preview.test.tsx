// @vitest-environment happy-dom
import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { adminFormsSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import { FormsAdmin } from "./FormsAdmin";

const hoisted = vi.hoisted(() => ({
  submitPublicForm: vi.fn(),
  formPatchDigest: vi.fn(async () => "base-hash"),
  fetch: vi.fn(() => {
    throw new Error("draft preview must not fetch");
  }),
}));

vi.mock("../../../core/components/MountAction", () => ({
  useMountAction: () => undefined,
}));

vi.mock("../../../core/forms-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../core/forms-api")>();
  return { ...actual, submitPublicForm: hoisted.submitPublicForm };
});

vi.mock("../../../core/actions/forms-ai-model", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../core/actions/forms-ai-model")>();
  return { ...actual, formPatchDigest: hoisted.formPatchDigest };
});

type PanelLabels = Parameters<typeof FormsAdmin>[0]["props"];

const LABELS = (() => {
  const spec = adminFormsSpec as
    { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> } | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "FormsAdmin",
  );
  return (panel?.props ?? {}) as unknown as PanelLabels;
})();

const DEFINITION = {
  title: "Spring workshop",
  description: null,
  fields: [{ key: "full_name", type: "text" as const, label: "Full name", required: true }],
  settings: {},
  steps: [],
  endings: [],
  computed: [],
  logicTests: [],
};

const ROW = {
  id: "form-1",
  slug: "spring-workshop",
  status: "draft" as const,
  revision: 0,
  definition: DEFINITION,
  updatedAt: "2026-12-26T12:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.submitPublicForm.mockReset();
  hoisted.formPatchDigest.mockClear();
  hoisted.fetch.mockClear();
  vi.stubGlobal("fetch", hoisted.fetch);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  store = createStateStore({});
  store.set(ADMIN_STATE.forms.list, [ROW]);
  store.set(ADMIN_STATE.forms.listNextCursor, null);
  store.set(ADMIN_STATE.forms.listCursors, [null]);
  store.set(ADMIN_STATE.forms.loading, false);
  store.set(ADMIN_STATE.forms.locales, ["en-US"]);
  store.set(ADMIN_STATE.forms.defaultLocale, "en-US");
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  for (let tick = 0; tick < 3; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function buttonByText(text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === text,
  );
  if (!button) throw new Error(`button '${text}' not rendered`);
  return button;
}

async function renderAndOpenEditor(): Promise<void> {
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        <FormsAdmin props={LABELS} emit={() => undefined} />
      </JSONUIProvider>,
    );
    await settle();
  });
  await act(async () => {
    buttonByText(LABELS.editLabel).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await settle();
}

async function openPreview(): Promise<void> {
  await act(async () => {
    buttonByText(LABELS.previewAction).click();
    await settle();
  });
}

async function clickTestSubmit(): Promise<void> {
  await act(async () => {
    buttonByText(LABELS.previewTestSubmitLabel).click();
    await settle();
  });
}

function setInput(id: string, value: string): void {
  const input = container.querySelector<HTMLInputElement>(`#${id}`);
  if (!input) throw new Error(`input ${id} not rendered`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function setSelect(id: string, value: string): void {
  const select = container.querySelector<HTMLSelectElement>(`#${id}`);
  if (!select) throw new Error(`select ${id} not rendered`);
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function seedForm(definition: Record<string, unknown>): void {
  store.set(ADMIN_STATE.forms.list, [{ ...ROW, definition }]);
}

async function clickButton(text: string): Promise<void> {
  await act(async () => {
    buttonByText(text).click();
    await settle();
  });
}

describe("FormsAdmin draft preview", () => {
  it("renders the current draft with a clearly labelled local test submit and never submits", async () => {
    await renderAndOpenEditor();
    await openPreview();

    expect(container.textContent).toContain("Draft preview");
    expect(container.textContent).toContain("Test — nothing saved");
    expect(container.querySelector("input#full_name")).not.toBeNull();

    await clickTestSubmit();
    expect(container.textContent).toContain("Some answers are missing or invalid.");
    expect(container.textContent).toContain("Test — nothing saved");
    expect(hoisted.submitPublicForm).not.toHaveBeenCalled();
    expect(hoisted.fetch).not.toHaveBeenCalled();

    await act(async () => {
      setInput("full_name", "Ada");
    });
    await clickTestSubmit();

    expect(container.textContent).toContain("Test complete — nothing was saved.");
    expect(hoisted.submitPublicForm).not.toHaveBeenCalled();
    expect(hoisted.fetch).not.toHaveBeenCalled();
  });

  it("previews unsaved editor edits rather than the stored revision", async () => {
    await renderAndOpenEditor();
    await act(async () => {
      setInput("form-title", "Edited workshop");
    });
    await openPreview();

    expect(container.textContent).toContain("Edited workshop");
    expect(container.textContent).not.toContain("Spring workshop");
  });

  it("walks steps, visibleIf/requiredIf and computed values, and ends without saving", async () => {
    seedForm({
      title: "Workshop signup",
      description: null,
      fields: [
        { key: "name", type: "text", label: "Name", required: true },
        {
          key: "topic",
          type: "select",
          label: "Topic",
          options: [
            { value: "studio", label: "Studio" },
            { value: "biz", label: "Business" },
          ],
        },
        {
          key: "email",
          type: "email",
          label: "Email",
          requiredIf: { field: "topic", operator: "equals", value: "biz" },
        },
        {
          key: "company",
          type: "text",
          label: "Company",
          visibleIf: { field: "topic", operator: "equals", value: "biz" },
        },
        { key: "qty", type: "number", label: "Seats" },
      ],
      settings: {},
      steps: [
        { key: "one", title: "About you", fields: ["name", "topic"] },
        { key: "two", title: "Details", fields: ["email", "company", "qty"] },
      ],
      endings: [{ key: "thanks", title: "Thanks", default: true }],
      computed: [
        {
          key: "total",
          label: "Total",
          expression: { add: [{ field: "qty" }, 1] },
          showToRespondent: true,
        },
      ],
      logicTests: [],
    });
    await renderAndOpenEditor();
    await openPreview();

    expect(container.textContent).toContain("Step 1 of 2");
    expect(container.querySelector("input#name")).not.toBeNull();
    // Before the trigger answer, the conditional field is not shown.
    await clickButton(LABELS.previewNextStepLabel);
    expect(container.textContent).toContain("Step 2 of 2");
    expect(container.querySelector("input#company")).toBeNull();
    await clickButton(LABELS.previewPreviousStepLabel);
    expect(container.textContent).toContain("Step 1 of 2");

    await act(async () => {
      setInput("name", "Ada");
      setSelect("topic", "biz");
    });
    await clickButton(LABELS.previewNextStepLabel);
    expect(container.querySelector("input#email")).not.toBeNull();
    expect(container.querySelector("input#company")).not.toBeNull();

    await clickTestSubmit();
    expect(container.textContent).toContain("Some answers are missing or invalid.");
    expect(container.textContent).toContain("Test — nothing saved");

    await act(async () => {
      setInput("email", "ada@example.com");
      setInput("qty", "2");
      setInput("company", "Example Co");
    });
    expect(container.querySelector('[data-computed="total"]')?.textContent).toBe("3");
    await clickTestSubmit();

    expect(container.textContent).toContain("Thanks");
    expect(container.textContent).toContain("Test complete — nothing was saved.");
    expect(hoisted.submitPublicForm).not.toHaveBeenCalled();
    expect(hoisted.fetch).not.toHaveBeenCalled();
  });

  it("reaches an ending with a required disabled file field and a payment field without API calls", async () => {
    seedForm({
      title: "Upload and pay",
      description: null,
      fields: [
        { key: "portfolio", type: "file", label: "Portfolio", required: true },
        {
          key: "fee",
          type: "payment",
          label: "Workshop fee",
          price: { amountMinor: 2500, currency: "USD", label: "one seat" },
        },
      ],
      settings: {},
      steps: [],
      endings: [{ key: "received", title: "Received", default: true }],
      computed: [],
      logicTests: [],
    });
    await renderAndOpenEditor();
    await openPreview();

    const fileInput = container.querySelector<HTMLInputElement>("input#portfolio");
    expect(fileInput).not.toBeNull();
    expect(fileInput?.disabled).toBe(true);
    expect(container.querySelector('label[for="portfolio"]')?.textContent).toContain("*");
    expect(container.textContent).toContain(LABELS.previewFileUnavailableLabel);
    expect(container.querySelector("#fee")?.textContent).toContain("Workshop fee");
    expect(container.querySelector("input#fee")).toBeNull();

    await clickTestSubmit();

    expect(container.textContent).toContain("Received");
    expect(container.textContent).toContain("Test — nothing saved");
    expect(hoisted.submitPublicForm).not.toHaveBeenCalled();
    expect(hoisted.fetch).not.toHaveBeenCalled();
  });
});
