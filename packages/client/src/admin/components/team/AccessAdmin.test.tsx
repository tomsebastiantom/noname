// @vitest-environment happy-dom

import { accessAdminLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessAdmin, AccessTab, accessTabFromPathname } from "./AccessAdmin";

const PROPS = {
  ...accessAdminLabels,
  peopleHref: "/admin/settings/access",
  teamsHref: "/admin/settings/access/teams",
  folderAccessHref: "/admin/settings/access/folder-access",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "", "/admin/settings/access");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  window.history.replaceState(null, "", "/");
});

function renderAccess(): void {
  act(() => {
    root.render(
      <AccessAdmin props={PROPS as never} emit={() => {}}>
        <AccessTab props={{ tab: "people" }} emit={() => {}}>
          <p>People form</p>
        </AccessTab>
        <AccessTab props={{ tab: "teams" }} emit={() => {}}>
          <p>Teams form</p>
        </AccessTab>
        <AccessTab props={{ tab: "folder-access" }} emit={() => {}}>
          <p>Folder form</p>
        </AccessTab>
      </AccessAdmin>,
    );
  });
}

describe("AccessAdmin", () => {
  it("maps the old URLs and the tab routes to their tab", () => {
    expect(accessTabFromPathname("/admin/settings/users")).toBe("people");
    expect(accessTabFromPathname("/admin/settings/scope")).toBe("folder-access");
    expect(accessTabFromPathname("/admin/settings/access")).toBe("people");
    expect(accessTabFromPathname("/admin/settings/access/teams")).toBe("teams");
    expect(accessTabFromPathname("/admin/settings/access/folder-access")).toBe("folder-access");
  });

  it("shows only the active tab's form and follows the tab link", () => {
    renderAccess();
    expect(container.textContent).toContain("People form");
    expect(container.textContent).not.toContain("Teams form");
    expect(
      container.querySelector('a[href="/admin/settings/access"]')?.getAttribute("aria-current"),
    ).toBe("page");

    const teams = container.querySelector<HTMLAnchorElement>(
      'a[href="/admin/settings/access/teams"]',
    );
    act(() => teams?.click());

    expect(container.textContent).toContain("Teams form");
    expect(container.textContent).not.toContain("People form");
    expect(teams?.getAttribute("aria-current")).toBe("page");
  });

  it("opens the Folder access tab for the old Content access URL", () => {
    window.history.replaceState(null, "", "/admin/settings/scope");
    renderAccess();
    expect(container.textContent).toContain("Folder form");
    expect(container.textContent).not.toContain("People form");
  });
});
