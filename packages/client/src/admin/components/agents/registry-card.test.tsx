// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegisteredAgent } from "../../../auth/agents";
import type { CatalogSubmit } from "../../../core/use-catalog-submit";
import type { AgentsAdminLabels } from "./agents-admin-labels";
import { RegistryCard } from "./registry-card";

const LABELS = {
  registrySectionTitle: "Registered agents",
  registrySectionDescription: "Create agents that draft on your behalf.",
  slugLabel: "Slug",
  slugPlaceholder: "copy-assistant",
  labelLabel: "Display name",
  labelPlaceholder: "Copy assistant",
  agentTypeLabel: "Agent type",
  agentTypePlaceholder: "Agent type cap.",
  agentTypeUntypedLabel: "Untyped (legacy)",
  agentTypeColumnHeader: "Agent type",
  registerLabel: "Register agent",
  registeringLabel: "Registering…",
  deleteLabel: "Delete",
  deleteConfirm: "Delete agent {slug}? This revokes all folder access.",
  grantFolderLabel: "Grant folder editor access",
  loadingLabel: "Loading agents",
  retryLabel: "Retry",
  emptyRegistryMessage: "No agents yet.",
  previousLabel: "Previous",
  nextLabel: "Next",
  slugColumnHeader: "Slug",
  labelColumnHeader: "Name",
  ownerColumnHeader: "Owner",
  unknownUserLabel: "Unknown user",
  copyUserIdLabel: "Copy user ID",
  folderSelectLabel: "Folder",
} as unknown as AgentsAdminLabels;

const SUBMIT = vi.fn(async () => {});
const CATALOG = {
  submit: SUBMIT,
  run: vi.fn(async () => {}),
  executeAction: vi.fn(async () => {}),
  pending: false,
  error: null,
  success: null,
  setError: vi.fn(),
  setSuccess: vi.fn(),
  clearError: vi.fn(),
  clearSuccess: vi.fn(),
  reset: vi.fn(),
} satisfies CatalogSubmit;

const AGENT: RegisteredAgent = {
  id: "agent-1",
  orgId: "404294781938761764",
  slug: "404294781938761764:live-site-builder",
  label: "Live Site Builder",
  ownerUserId: "user-1",
  owner: { displayName: "ZITADEL Admin", email: "admin@zitadel.localhost" },
  zitadelAgentUserId: null,
  allowedTools: [],
  agentType: "site_builder",
  createdAt: "2026-12-21T00:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;

function render(): void {
  act(() => {
    root.render(
      <RegistryCard
        labels={LABELS}
        registry={[AGENT]}
        catalog={CATALOG}
        slug=""
        setSlug={() => {}}
        label=""
        setLabel={() => {}}
        agentType=""
        setAgentType={() => {}}
        selectedAgentId={AGENT.id}
        setSelectedAgentId={() => {}}
        folderSlug=""
        setFolderSlug={() => {}}
        folderCatalog={[]}
        folderOptions={[]}
        registryNextCursor={null}
        registryCursors={[null]}
        loading={false}
        error={null}
        onRetry={() => {}}
        onNextRegistryPage={() => {}}
        onPreviousRegistryPage={() => {}}
      />,
    );
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  SUBMIT.mockClear();
  vi.unstubAllGlobals();
});

describe("RegistryCard agent identity display", () => {
  it("shows the human label and tenant-local slug, never the internal org-scoped id", () => {
    render();

    expect(container.textContent).toContain("Live Site Builder");
    expect(container.textContent).toContain("live-site-builder");
    expect(container.textContent).not.toContain("404294781938761764:live-site-builder");
    expect(container.querySelector("#agent-picker")?.textContent).toContain(
      "Live Site Builder (live-site-builder)",
    );
  });

  it("asks for deletion by the human label instead of the internal slug", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    render();

    const deleteButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Delete",
    ) as HTMLButtonElement;
    act(() => deleteButton.click());

    expect(confirm).toHaveBeenCalledWith(
      "Delete agent Live Site Builder? This revokes all folder access.",
    );
    expect(SUBMIT).not.toHaveBeenCalled();
  });
});
