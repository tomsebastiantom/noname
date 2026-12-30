// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appLocationHref,
  getAppLocation,
  navigateApp,
  type AppLocation,
  useAppLocation,
  useAppPathname,
} from "./app-navigation";
import {
  appHref,
  appLocationFromHref,
  appQueryValue,
  type AppUrlStateSetter,
  useAppQueryParam,
  useAppUrlState,
  withAppQuery,
} from "./app-url-state";

type Draft = { q: string; status: string };

function parseDraft(location: AppLocation): Draft {
  return {
    q: appQueryValue(location, "q") ?? "",
    status: appQueryValue(location, "status") ?? "",
  };
}

function serializeDraft(value: Draft, location: AppLocation): string {
  return appLocationHref(
    withAppQuery(location, {
      q: value.q.trim() || null,
      status: value.status || null,
    }),
  );
}

let setDraft: AppUrlStateSetter<Draft> = () => undefined;
let setQuery: AppUrlStateSetter<string | null> = () => undefined;
let leaveDraft = false;
let pathnameRenders = 0;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function DraftProbe() {
  const [value, set] = useAppUrlState<Draft>({
    parse: parseDraft,
    serialize: serializeDraft,
    beforeLeave: (_current, next) => !(leaveDraft && next.q === "blocked"),
  });
  setDraft = set;
  return <output data-testid="draft">{`${value.q}|${value.status}`}</output>;
}

function QueryProbe() {
  const [value, set] = useAppQueryParam("q", { normalize: (raw) => raw?.trim() || null });
  setQuery = set;
  return <output data-testid="query">{value ?? "missing"}</output>;
}

function LocationProbe() {
  const location = useAppLocation();
  return <output data-testid="location">{appLocationHref(location)}</output>;
}

function PathnameProbe() {
  pathnameRenders += 1;
  return <output data-testid="pathname">{useAppPathname()}</output>;
}

async function render(element: ReactElement): Promise<{ container: HTMLDivElement; root: Root }> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(element));
  return { container, root };
}

async function setUrl(url: string, dispatchPopState = true): Promise<void> {
  await act(async () => {
    window.history.pushState(null, "", url);
    if (dispatchPopState) window.dispatchEvent(new PopStateEvent("popstate"));
  });
}

describe("shared app URL state", () => {
  let mounted: Array<{ container: HTMLDivElement; root: Root }> = [];

  beforeEach(() => {
    window.history.replaceState({}, "", "/admin/settings/flags?tab=all#anchor");
    mounted = [];
    setDraft = () => undefined;
    setQuery = () => undefined;
    leaveDraft = false;
    pathnameRenders = 0;
  });

  afterEach(async () => {
    for (const entry of mounted) {
      await act(async () => entry.root.unmount());
      entry.container.remove();
    }
    vi.restoreAllMocks();
  });

  it("round-trips a location object and changes only named query fields", () => {
    const location = appLocationFromHref("/admin/settings/flags?tab=all&q=old#anchor");
    expect(location).toEqual({
      pathname: "/admin/settings/flags",
      search: "?tab=all&q=old",
      hash: "#anchor",
    });
    expect(appLocationHref(withAppQuery(location, { q: "checkout", status: "active" }))).toBe(
      "/admin/settings/flags?tab=all&q=checkout&status=active#anchor",
    );
    expect(appLocationHref(withAppQuery(location, { q: "", old: null, other: undefined }))).toBe(
      "/admin/settings/flags?tab=all#anchor",
    );
    expect(appHref("/login", { redirect: "/admin/settings/flags", mfa: "1" })).toBe(
      "/login?redirect=%2Fadmin%2Fsettings%2Fflags&mfa=1",
    );
  });

  it("keeps pathname subscribers from re-rendering on query-only changes", async () => {
    window.history.replaceState({}, "", "/admin/settings/sessions");
    const { container, root } = await render(<PathnameProbe />);
    mounted.push({ container, root });
    expect(pathnameRenders).toBe(1);

    await act(async () => navigateApp("/admin/settings/sessions?trace=one", { replace: true }));
    expect(pathnameRenders).toBe(1);
    expect(container.querySelector("[data-testid=pathname]")?.textContent).toBe(
      "/admin/settings/sessions",
    );

    await act(async () => navigateApp("/admin/settings/flags"));
    expect(pathnameRenders).toBe(2);
    expect(container.querySelector("[data-testid=pathname]")?.textContent).toBe(
      "/admin/settings/flags",
    );
  });

  it("parses the initial URL, writes filters with replace, preserves other parameters, and follows history", async () => {
    window.history.replaceState({}, "", "/admin/settings/flags?tab=all&q=old#anchor");
    const replace = vi.spyOn(window.history, "replaceState");
    const push = vi.spyOn(window.history, "pushState");
    const { container, root } = await render(<DraftProbe />);
    mounted.push({ container, root });

    expect(container.querySelector("[data-testid=draft]")?.textContent).toBe("old|");

    await act(async () => setDraft({ q: "checkout", status: "active" }, { replace: true }));
    expect(appLocationHref(getAppLocation())).toBe(
      "/admin/settings/flags?tab=all&q=checkout&status=active#anchor",
    );
    expect(container.querySelector("[data-testid=draft]")?.textContent).toBe("checkout|active");
    expect(replace).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();

    await setUrl("/admin/settings/flags?tab=all&q=back&status=active#anchor");
    expect(container.querySelector("[data-testid=draft]")?.textContent).toBe("back|active");
  });

  it("pushes by default and does not write when the serialized URL is unchanged", async () => {
    const push = vi.spyOn(window.history, "pushState");
    const { container, root } = await render(<DraftProbe />);
    mounted.push({ container, root });

    await act(async () => setDraft({ q: "", status: "" }));
    expect(push).not.toHaveBeenCalled();

    await act(async () => setDraft({ q: "new", status: "" }));
    expect(push).toHaveBeenCalledTimes(1);
    expect(appLocationHref(getAppLocation())).toBe("/admin/settings/flags?tab=all&q=new#anchor");
  });

  it("blocks a URL change when beforeLeave refuses it and restores the current URL and value", async () => {
    window.history.replaceState({}, "", "/admin/settings/flags?tab=all&q=old#anchor");
    leaveDraft = true;
    const { container, root } = await render(
      <>
        <DraftProbe />
        <LocationProbe />
      </>,
    );
    mounted.push({ container, root });

    await setUrl("/admin/settings/flags?q=blocked");
    expect(appLocationHref(getAppLocation())).toBe("/admin/settings/flags?tab=all&q=old#anchor");
    expect(container.querySelector("[data-testid=draft]")?.textContent).toBe("old|");
    expect(container.querySelector("[data-testid=location]")?.textContent).toBe(
      "/admin/settings/flags?tab=all&q=old#anchor",
    );
  });

  it("exposes one query value through the convenience hook with normalization and removal", async () => {
    window.history.replaceState({}, "", "/admin/settings/flags?tab=all&q=old");
    const { container, root } = await render(<QueryProbe />);
    mounted.push({ container, root });
    expect(container.querySelector("[data-testid=query]")?.textContent).toBe("old");

    await act(async () => setQuery("  new  ", { replace: true }));
    expect(appLocationHref(getAppLocation())).toBe("/admin/settings/flags?tab=all&q=new");
    expect(container.querySelector("[data-testid=query]")?.textContent).toBe("new");

    await act(async () => setQuery(null, { replace: true }));
    expect(appLocationHref(getAppLocation())).toBe("/admin/settings/flags?tab=all");
    expect(container.querySelector("[data-testid=query]")?.textContent).toBe("missing");
  });

  it("subscribes readers to location changes made by navigateApp", async () => {
    window.history.replaceState({}, "", "/admin/settings/flags");
    const { container, root } = await render(<LocationProbe />);
    mounted.push({ container, root });

    await act(async () => navigateApp("/admin/settings/sessions?session=s1#player"));
    expect(container.querySelector("[data-testid=location]")?.textContent).toBe(
      "/admin/settings/sessions?session=s1#player",
    );
  });
});
