// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAdminWorkQueueCounts } from "./useAdminWorkQueueCounts";

const mocks = vi.hoisted(() => ({
  reviewQueue: vi.fn(),
  overview: vi.fn(),
}));

vi.mock("../../auth/agents", () => ({ fetchAgentReviewQueue: mocks.reviewQueue }));
vi.mock("../../lib/api", () => ({ apiFetchDataParsed: mocks.overview }));

const SECTIONS = [
  {
    label: "AI",
    items: [{ href: "/admin/settings/agents" }],
  },
  {
    label: "Settings",
    items: [{ href: "/admin/settings/integrations" }],
  },
];

function Harness() {
  const { badges } = useAdminWorkQueueCounts(SECTIONS, "home");
  return <output data-badges={JSON.stringify(badges)} />;
}

let container: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.reviewQueue.mockResolvedValue({ reviews: [{ id: "review-1" }, { id: "review-2" }] });
  mocks.overview.mockResolvedValue({
    attention: [{ id: "deliveries_failed", count: 4, href: "/admin/settings/integrations" }],
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useAdminWorkQueueCounts", () => {
  it("shows the real review-queue and failed-delivery counts against their routes", async () => {
    act(() => root.render(<Harness />));
    await settle();
    const output = container.querySelector("output");
    expect(JSON.parse(output?.getAttribute("data-badges") ?? "{}")).toEqual({
      "/admin/settings/agents": 2,
      "/admin/settings/integrations": 4,
    });
    expect(mocks.reviewQueue).toHaveBeenCalledTimes(1);
    expect(mocks.overview).toHaveBeenCalledTimes(1);
  });

  it("shows no badge when a read is denied or the queue is empty", async () => {
    mocks.reviewQueue.mockRejectedValue(new Error("forbidden"));
    mocks.overview.mockResolvedValue({ attention: [] });
    act(() => root.render(<Harness />));
    await settle();
    expect(container.querySelector("output")?.getAttribute("data-badges")).toBe("{}");
  });
});
