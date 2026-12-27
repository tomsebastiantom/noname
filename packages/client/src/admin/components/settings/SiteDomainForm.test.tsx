// @vitest-environment happy-dom

import { siteDomainLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../../lib/api";
import { SiteDomainForm } from "./SiteDomainForm";

const mocks = vi.hoisted(() => ({
  loadSiteDomain: vi.fn(),
  loadTenantSiteDomain: vi.fn(),
  saveSiteDomain: vi.fn(),
  saveTenantSiteDomain: vi.fn(),
}));

vi.mock("./site-domain-client", () => ({
  ...mocks,
  renameMayHaveCommitted: (error: unknown) =>
    error instanceof ApiFailureError && error.status === 503,
}));

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderForm(): Promise<void> {
  await act(async () => {
    root.render(<SiteDomainForm props={{ ...siteDomainLabels }} emit={() => undefined} />);
    await flush();
  });
}

function input(): HTMLInputElement {
  const element = container.querySelector("#site-domain-slug");
  if (!(element instanceof HTMLInputElement)) throw new Error("site address input not rendered");
  return element;
}

async function setInput(value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
  });
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`button ${text} not rendered`);
  return found;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await flush();
  });
}

function setLocation(url: string): void {
  const happyDOM = (window as Window & { happyDOM?: { setURL(url: string): void } }).happyDOM;
  happyDOM?.setURL(url);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.loadSiteDomain.mockReset();
  mocks.loadTenantSiteDomain.mockReset();
  mocks.saveSiteDomain.mockReset();
  mocks.saveTenantSiteDomain.mockReset();
  setLocation("http://localhost/");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SiteDomainForm rename confirmation", () => {
  it("requires explicit confirmation before renaming and shows the old and new URLs", async () => {
    mocks.loadSiteDomain.mockResolvedValue({ orgId: "org-1", slug: "old-store" });
    mocks.saveSiteDomain.mockResolvedValue({ orgId: "org-1", slug: "new-store" });
    await renderForm();

    await setInput("new-store");
    await click(button(siteDomainLabels.saveLabel));

    // Nothing is written until the operator confirms the consequence.
    expect(mocks.saveSiteDomain).not.toHaveBeenCalled();
    expect(container.textContent).toContain(siteDomainLabels.confirmTitle);
    expect(container.textContent).toContain(siteDomainLabels.currentAddressLabel);
    expect(container.textContent).toContain(siteDomainLabels.newAddressLabel);
    expect(container.textContent).toContain("old-store.localhost");
    expect(container.textContent).toContain("new-store.localhost");
    expect(container.textContent).toContain(siteDomainLabels.oldAddressStopsServingLabel);

    // Dismissing keeps the current address and sends nothing.
    await click(button(siteDomainLabels.confirmDismissLabel));
    expect(mocks.saveSiteDomain).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain(siteDomainLabels.oldAddressStopsServingLabel);
    expect(input().value).toBe("new-store");

    // Re-open and explicitly confirm: only now does the rename go out.
    await click(button(siteDomainLabels.saveLabel));
    await click(button(siteDomainLabels.confirmRenameLabel));
    expect(mocks.saveSiteDomain).toHaveBeenCalledTimes(1);
    expect(mocks.saveSiteDomain).toHaveBeenCalledWith("new-store");
    expect(container.textContent).toContain(siteDomainLabels.successMessage);
  });

  it("shows only the new address when the site has no public address yet", async () => {
    mocks.loadSiteDomain.mockResolvedValue({ orgId: "org-1", slug: null });
    mocks.saveSiteDomain.mockResolvedValue({ orgId: "org-1", slug: "fresh-store" });
    await renderForm();

    await setInput("fresh-store");
    await click(button(siteDomainLabels.saveLabel));

    expect(mocks.saveSiteDomain).not.toHaveBeenCalled();
    expect(container.textContent).toContain(siteDomainLabels.noCurrentAddressLabel);
    expect(container.textContent).not.toContain(siteDomainLabels.oldAddressStopsServingLabel);
    expect(container.textContent).toContain(siteDomainLabels.claimAddressNoteLabel);
    expect(container.textContent).toContain("fresh-store.localhost");

    await click(button(siteDomainLabels.confirmClaimLabel));
    expect(mocks.saveSiteDomain).toHaveBeenCalledWith("fresh-store");
    expect(container.textContent).toContain(siteDomainLabels.successMessage);
  });

  it("saves an unchanged address directly (repair path, no rename confirmation)", async () => {
    mocks.loadSiteDomain.mockResolvedValue({ orgId: "org-1", slug: "old-store" });
    mocks.saveSiteDomain.mockResolvedValue({ orgId: "org-1", slug: "old-store" });
    await renderForm();

    await click(button(siteDomainLabels.saveLabel));

    expect(mocks.saveSiteDomain).toHaveBeenCalledWith("old-store");
    expect(container.textContent).not.toContain(siteDomainLabels.oldAddressStopsServingLabel);
  });

  it("surfaces a failed rename after confirmation and keeps the draft for a retry", async () => {
    mocks.loadSiteDomain.mockResolvedValue({ orgId: "org-1", slug: "old-store" });
    mocks.saveSiteDomain.mockRejectedValue(
      new ApiFailureError("site address is already taken", "CONFLICT", 409),
    );
    await renderForm();

    await setInput("taken-store");
    await click(button(siteDomainLabels.saveLabel));
    await click(button(siteDomainLabels.confirmRenameLabel));

    expect(mocks.saveSiteDomain).toHaveBeenCalledWith("taken-store");
    expect(container.textContent).toContain("site address is already taken");
    expect(container.textContent).not.toContain(siteDomainLabels.oldAddressStopsServingLabel);
    expect(input().value).toBe("taken-store");
  });

  it("re-reads the truth after a post-commit 503 and reports that the rename may have landed", async () => {
    mocks.loadSiteDomain
      .mockResolvedValueOnce({ orgId: "org-1", slug: "old-store" })
      .mockResolvedValueOnce({ orgId: "org-1", slug: "new-store" });
    mocks.saveSiteDomain.mockRejectedValue(
      new ApiFailureError("edge cache could not be refreshed", "UNAVAILABLE", 503),
    );
    await renderForm();

    await setInput("new-store");
    await click(button(siteDomainLabels.saveLabel));
    await click(button(siteDomainLabels.confirmRenameLabel));

    expect(mocks.loadSiteDomain).toHaveBeenCalledTimes(2);
    expect(input().value).toBe("new-store");
    expect(container.textContent).toContain("edge cache could not be refreshed");
    expect(container.textContent).toContain(siteDomainLabels.renameMayHaveLanded);
  });

  it("keeps the server's error handling for the platform override path", async () => {
    mocks.loadTenantSiteDomain.mockResolvedValue({ orgId: "org-2", slug: "tenant-store" });
    mocks.saveTenantSiteDomain.mockResolvedValue({ orgId: "org-2", slug: "renamed-store" });
    await act(async () => {
      root.render(
        <SiteDomainForm props={{ ...siteDomainLabels, orgId: "org-2" }} emit={() => undefined} />,
      );
      await flush();
    });

    await setInput("renamed-store");
    await click(button(siteDomainLabels.saveLabel));
    expect(mocks.saveTenantSiteDomain).not.toHaveBeenCalled();
    expect(container.textContent).toContain("tenant-store.localhost");
    expect(container.textContent).toContain("renamed-store.localhost");

    await click(button(siteDomainLabels.confirmRenameLabel));
    expect(mocks.saveTenantSiteDomain).toHaveBeenCalledWith("org-2", "renamed-store");
    expect(mocks.saveSiteDomain).not.toHaveBeenCalled();
  });

  it("focuses the rename confirmation heading and restores focus to Save when cancelled", async () => {
    mocks.loadSiteDomain.mockResolvedValue({ orgId: "org-1", slug: "old-store" });
    await renderForm();
    await setInput("new-store");

    const save = button(siteDomainLabels.saveLabel);
    await click(save);

    const heading = [...container.querySelectorAll("h2")].find(
      (candidate) => candidate.textContent?.trim() === siteDomainLabels.confirmTitle,
    );
    if (!heading) throw new Error("confirmation heading not rendered");
    expect(document.activeElement).toBe(heading);

    await click(button(siteDomainLabels.confirmDismissLabel));
    expect(document.activeElement).toBe(save);
  });

  it("labels a slug-only fallback as a site address when the host cannot produce a tenant URL", async () => {
    setLocation("http://127.0.0.1:5173/admin/settings/domain");
    mocks.loadSiteDomain.mockResolvedValue({ orgId: "org-1", slug: "old-store" });
    await renderForm();
    await setInput("new-store");
    await click(button(siteDomainLabels.saveLabel));

    expect(container.textContent).toContain(siteDomainLabels.currentSiteAddressLabel);
    expect(container.textContent).toContain(siteDomainLabels.newSiteAddressLabel);
    expect(container.textContent).not.toContain("new-store.127.0.0.1");
    expect(container.textContent).toContain("old-store");
    expect(container.textContent).toContain("new-store");
  });
});
