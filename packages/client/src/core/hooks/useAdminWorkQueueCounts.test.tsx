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

const LINKS = [{ href: "/admin/settings/agents" }, { href: "/admin/settings/integrations" }];

function Harness({
  links = LINKS,
  reviewHref = null,
  sharedReviewCount,
}: {
  links?: typeof LINKS;
  reviewHref?: string | null;
  sharedReviewCount?: number;
}) {
  const { badges, reviewCount } = useAdminWorkQueueCounts(
    links,
    "home",
    reviewHref,
    sharedReviewCount,
  );
  return <output data-badges={JSON.stringify(badges)} data-review-count={String(reviewCount)} />;
}

function queue(counts: {
  needsMyReview: number;
  waitingOnSomeoneElse: number;
  readyToApply: number;
  actionable: number;
}) {
  return {
    reviews: [{ id: "review-1" }, { id: "review-2" }],
    counts,
  };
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
  mocks.reviewQueue.mockResolvedValue(
    queue({ needsMyReview: 1, waitingOnSomeoneElse: 0, readyToApply: 1, actionable: 2 }),
  );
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
    act(() => root.render(<Harness reviewHref="/admin/settings/agents/review" />));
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

  it("renders no badge for an empty review queue", async () => {
    mocks.reviewQueue.mockResolvedValue(
      queue({ needsMyReview: 0, waitingOnSomeoneElse: 0, readyToApply: 0, actionable: 0 }),
    );
    mocks.overview.mockResolvedValue({ attention: [] });
    act(() => root.render(<Harness />));
    await settle();
    expect(container.querySelector("output")?.getAttribute("data-badges")).toBe("{}");
  });

  it("does not read a queue when its route is absent from the projected manifest", async () => {
    act(() => root.render(<Harness links={[{ href: "/admin" }]} />));
    await settle();
    expect(mocks.reviewQueue).not.toHaveBeenCalled();
    expect(mocks.overview).not.toHaveBeenCalled();
    expect(container.querySelector("output")?.getAttribute("data-badges")).toBe("{}");
  });

  it("keeps the last known count when a later background read fails", async () => {
    act(() => root.render(<Harness />));
    await settle();
    mocks.reviewQueue.mockRejectedValueOnce(new Error("transient"));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await settle();
    expect(
      JSON.parse(container.querySelector("output")?.getAttribute("data-badges") ?? "{}"),
    ).toEqual({
      "/admin/settings/agents": 2,
      "/admin/settings/integrations": 4,
    });
  });

  it("uses the explicit actionable count rather than the raw number of rows", async () => {
    mocks.reviewQueue.mockResolvedValue(
      queue({ needsMyReview: 1, waitingOnSomeoneElse: 2, readyToApply: 0, actionable: 1 }),
    );
    act(() => root.render(<Harness reviewHref="/admin/settings/agents/review" />));
    await settle();
    const output = container.querySelector("output");
    expect(JSON.parse(output?.getAttribute("data-badges") ?? "{}")).toEqual({
      "/admin/settings/agents": 1,
      "/admin/settings/integrations": 4,
    });
    expect(output?.getAttribute("data-review-count")).toBe("1");
  });

  it("exposes the top-bar review count when the review route is not a sidebar link", async () => {
    mocks.reviewQueue.mockResolvedValue(
      queue({ needsMyReview: 2, waitingOnSomeoneElse: 0, readyToApply: 1, actionable: 3 }),
    );
    act(() =>
      root.render(
        <Harness links={[{ href: "/admin" }]} reviewHref="/admin/settings/agents/review" />,
      ),
    );
    await settle();
    const output = container.querySelector("output");
    expect(JSON.parse(output?.getAttribute("data-badges") ?? "{}")).toEqual({});
    expect(output?.getAttribute("data-review-count")).toBe("3");
  });

  it("keeps the top-bar entry hidden when the projected review route is absent", async () => {
    act(() => root.render(<Harness links={[{ href: "/admin" }]} reviewHref={null} />));
    await settle();
    const output = container.querySelector("output");
    expect(mocks.reviewQueue).not.toHaveBeenCalled();
    expect(output?.getAttribute("data-review-count")).toBe("0");
  });

  it("applies the shared actionable count without a focus or route change and clears both surfaces at zero", async () => {
    mocks.reviewQueue.mockResolvedValue(
      queue({ needsMyReview: 5, waitingOnSomeoneElse: 0, readyToApply: 0, actionable: 5 }),
    );
    act(() =>
      root.render(<Harness reviewHref="/admin/settings/agents/review" sharedReviewCount={2} />),
    );
    await settle();
    let output = container.querySelector("output");
    expect(output?.getAttribute("data-review-count")).toBe("2");
    expect(JSON.parse(output?.getAttribute("data-badges") ?? "{}")).toEqual({
      "/admin/settings/agents": 2,
      "/admin/settings/integrations": 4,
    });

    act(() =>
      root.render(<Harness reviewHref="/admin/settings/agents/review" sharedReviewCount={0} />),
    );
    await act(async () => {
      await Promise.resolve();
    });
    output = container.querySelector("output");
    expect(output?.getAttribute("data-review-count")).toBe("0");
    expect(JSON.parse(output?.getAttribute("data-badges") ?? "{}")).toEqual({
      "/admin/settings/integrations": 4,
    });
  });
});
