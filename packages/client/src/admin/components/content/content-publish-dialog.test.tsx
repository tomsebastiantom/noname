// @vitest-environment happy-dom
import { adminContentSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentLocalePublication, ContentPublication } from "./content-entry-editor-state";
import type { ContentEntryAdminLabels } from "./content-entry-types";
import { ContentPublishDialog } from "./content-publish-dialog";

const LABELS = (() => {
  const spec = adminContentSpec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "ContentEntryAdmin",
  );
  return (panel?.props ?? {}) as unknown as ContentEntryAdminLabels;
})();

const SCHEMA = {
  fields: [
    { key: "title", type: "text" as const, required: true, isLocalizable: true, label: "Title" },
    {
      key: "price",
      type: "number" as const,
      required: false,
      isLocalizable: false,
      label: "Price",
    },
  ],
};

function locale(
  overrides: Partial<ContentLocalePublication> & { locale: string },
): ContentLocalePublication {
  return {
    enabled: true,
    state: "published",
    published: true,
    hasDraftChanges: false,
    canPublish: true,
    changedFields: [],
    missingRequiredFields: [],
    errors: [],
    publishedAt: "2026-12-16T10:00:00.000Z",
    publishedRevision: 1,
    ...overrides,
  };
}

function publication(
  locales: ContentLocalePublication[],
  shared: Partial<ContentPublication["shared"]> = {},
): ContentPublication {
  return {
    defaultLocale: "en-US",
    revision: 2,
    locales,
    shared: {
      published: true,
      hasDraftChanges: false,
      changedFields: [],
      missingRequiredFields: [],
      errors: [],
      publishedAt: "2026-12-16T10:00:00.000Z",
      publishedRevision: 1,
      ...shared,
    },
  };
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(node);
  });
}

function buttonWithText(fragment: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.includes(fragment),
  );
  if (!button) throw new Error(`no button containing ${fragment}`);
  return button;
}

function radioFor(fragment: string): HTMLInputElement {
  const label = [...container.querySelectorAll("label")].find((candidate) =>
    candidate.textContent?.includes(fragment),
  );
  const input = label?.querySelector<HTMLInputElement>('input[type="radio"]');
  if (!input) throw new Error(`no radio containing ${fragment}`);
  return input;
}

describe("ContentPublishDialog scope selection", () => {
  it("defaults to the changed current locale, disables invalid/no-change rows, and publishes only the chosen locale", async () => {
    const onPublish = vi.fn();
    const en = locale({ locale: "en-US" });
    const fr = locale({
      locale: "fr-FR",
      state: "draft_changes",
      hasDraftChanges: true,
      changedFields: ["title"],
    });
    const de = locale({
      locale: "de-DE",
      state: "invalid",
      hasDraftChanges: true,
      canPublish: false,
      changedFields: ["title"],
      missingRequiredFields: ["title"],
    });
    await render(
      <ContentPublishDialog
        publication={publication([en, fr, de])}
        currentLocale="fr-FR"
        schema={SCHEMA}
        labels={LABELS}
        busy={false}
        error={null}
        onClose={() => undefined}
        onPublish={onPublish}
      />,
    );

    expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-modal")).toBe("true");
    expect(container.textContent).toContain("Title");
    expect(container.textContent).toContain("Missing required fields: Title");
    expect(radioFor("Current locale only").checked).toBe(true);
    expect(radioFor("All enabled locales").disabled).toBe(true);

    // The selected-locales list shows checkboxes; only the changed, valid French row is enabled.
    await act(async () => {
      radioFor("Selected locales").click();
    });
    const rowChecks = [
      ...container.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]'),
    ];
    expect(rowChecks.map((input) => input.disabled)).toEqual([true, false, true]);

    const confirm = buttonWithText("fr-FR");
    expect(confirm.textContent).toContain("Publish");
    await act(async () => {
      confirm.click();
    });
    expect(onPublish).toHaveBeenCalledWith({ locales: ["fr-FR"] });
  });

  it("defaults a shared-only change to the shared scope and still offers all-enabled publish", async () => {
    const onPublish = vi.fn();
    const en = locale({ locale: "en-US" });
    const fr = locale({ locale: "fr-FR" });
    await render(
      <ContentPublishDialog
        publication={publication([en, fr], {
          hasDraftChanges: true,
          changedFields: ["price"],
        })}
        currentLocale="en-US"
        schema={SCHEMA}
        labels={LABELS}
        busy={false}
        error={null}
        onClose={() => undefined}
        onPublish={onPublish}
      />,
    );

    expect(container.textContent).toContain("Shared changes (Price)");
    expect(container.textContent).toContain("all published locales");
    expect(radioFor("Shared fields only").checked).toBe(true);
    const sharedConfirm = buttonWithText("Publish shared changes");
    await act(async () => {
      sharedConfirm.click();
    });
    expect(onPublish).toHaveBeenLastCalledWith({ shared: true });

    await act(async () => {
      radioFor("All enabled locales").click();
    });
    const allConfirm = buttonWithText("Publish all locales + shared changes");
    await act(async () => {
      allConfirm.click();
    });
    expect(onPublish).toHaveBeenLastCalledWith({ all: true });
  });

  it("disables confirmation and explains when there is nothing to publish", async () => {
    const onPublish = vi.fn();
    const en = locale({ locale: "en-US" });
    await render(
      <ContentPublishDialog
        publication={publication([en])}
        currentLocale="en-US"
        schema={SCHEMA}
        labels={LABELS}
        busy={false}
        error={null}
        onClose={() => undefined}
        onPublish={onPublish}
      />,
    );
    expect(container.textContent).toContain(LABELS.publishNoChangesLabel);
    const confirm = buttonWithText(LABELS.publishLabel);
    expect(confirm.disabled).toBe(true);
    await act(async () => {
      confirm.click();
    });
    expect(onPublish).not.toHaveBeenCalled();
  });
});
