import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { createAgentPagePreviewAuthorizer } from "./page-preview-authorizer";
import type { AgentTaskDTO } from "./ports";

function task(overrides: Partial<AgentTaskDTO> = {}): AgentTaskDTO {
  return {
    id: "run-1",
    orgId: "org-1",
    type: "orchestrate",
    status: "completed",
    prompt: "Build a page",
    input: { pageAddress: { path: "/pottery", locale: "en-US" } },
    output: null,
    error: null,
    model: null,
    providerId: null,
    credentialId: null,
    funding: null,
    tokens: null,
    registeredAgentId: "agent-1",
    createdBy: { actorId: "user-1" } as never,
    approvedBy: null,
    rejectedBy: null,
    createdAt: new Date("2026-12-23T00:00:00Z"),
    updatedAt: new Date("2026-12-23T00:00:00Z"),
    heartbeatAt: null,
    ...overrides,
  };
}

const PAGE_DRAFT = {
  runId: "run-1",
  path: "/caller-path",
  locale: "fr-FR",
  layoutRef: "caller-layout",
  contentRef: "product:caller",
};

function setup(overrides: { task?: AgentTaskDTO | null } = {}) {
  const get = vi.fn(async () => ("task" in overrides ? overrides.task : task()));
  const listAllForTask = vi.fn(async () => [{ id: "layout-draft", kind: "layout" }]);
  const resolvePreviewPage = vi.fn(async () => ({
    runId: "run-1",
    path: "/pottery",
    locale: "en-US",
    layoutRef: "pottery",
    contentRef: "product:content-doc",
  }));
  const authorize = createAgentPagePreviewAuthorizer({
    service: { get } as never,
    drafts: { listAllForTask } as never,
    registryStorage: { findById: vi.fn(async () => null) } as never,
    publisher: { resolvePreviewPage } as never,
  });
  return { authorize, get, listAllForTask, resolvePreviewPage };
}

describe("createAgentPagePreviewAuthorizer", () => {
  it("allows the run's starter and resolves the preview from the run, not the caller's refs", async () => {
    const { authorize, resolvePreviewPage } = setup();
    await expect(
      authorize({ orgId: "org-1", userId: "user-1", permissions: [], pageDraft: PAGE_DRAFT }),
    ).resolves.toEqual({
      runId: "run-1",
      path: "/pottery",
      locale: "en-US",
      layoutRef: "pottery",
      contentRef: "product:content-doc",
    });
    expect(resolvePreviewPage).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: "org-1",
        task: expect.objectContaining({ id: "run-1" }),
      }),
    );
  });

  it("allows a store agent admin as reviewer and rejects an outsider before reading drafts", async () => {
    const { authorize, listAllForTask } = setup();
    await expect(
      authorize({
        orgId: "org-1",
        userId: "reviewer-1",
        permissions: [PERMISSIONS.AGENT_MANAGE],
        pageDraft: PAGE_DRAFT,
      }),
    ).resolves.toMatchObject({ runId: "run-1" });

    const outsider = setup();
    await expect(
      outsider.authorize({
        orgId: "org-1",
        userId: "user-2",
        permissions: [],
        pageDraft: PAGE_DRAFT,
      }),
    ).resolves.toBeNull();
    expect(outsider.listAllForTask).not.toHaveBeenCalled();
    expect(listAllForTask).toHaveBeenCalled();
  });

  it("rejects an unknown run", async () => {
    const { authorize, listAllForTask } = setup({ task: null });
    await expect(
      authorize({ orgId: "org-1", userId: "user-1", permissions: [], pageDraft: PAGE_DRAFT }),
    ).resolves.toBeNull();
    expect(listAllForTask).not.toHaveBeenCalled();
  });
});
