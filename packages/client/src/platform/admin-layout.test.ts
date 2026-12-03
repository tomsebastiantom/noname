import type { Spec } from "@json-render/core";
import { describe, expect, it } from "vitest";
import { mergeAdminShellWithPanelChrome, panelChromeFromSpec } from "./admin-layout";

/**
 * CLI-10's decision, recorded as a contract rather than left implicit: **the panel spec owns the page copy, the shell renders it.**
 *
 * Live evidence (sidebar browser, admin, 2026-12-02): `/admin/settings/users` shows exactly one page heading — "Team members" — supplied by the panel's layout document and
 * rendered by the shell's header. Nothing duplicates it, because the panel itself does not carry a header.
 *
 * These tests pin the three behaviours that decision depends on: the copy comes from the spec, a transparent wrapper does not hide it, and a spec with no copy leaves the
 * shell's own title alone instead of blanking it.
 */
const spec = (elements: Record<string, unknown>, root: string): Spec =>
  ({ root, elements }) as unknown as Spec;

describe("panel page copy", () => {
  it("takes the title and description from the panel spec", () => {
    const panel = spec(
      {
        page: {
          type: "UsersAdminForm",
          props: { title: "Team members", description: "Invite staff" },
        },
      },
      "page",
    );

    expect(panelChromeFromSpec(panel)).toEqual({
      title: "Team members",
      description: "Invite staff",
    });
  });

  it("looks through a transparent wrapper to the content that carries the copy", () => {
    // Stack/panel blocks are transparent: they wrap, they do not own content.
    const panel = spec(
      {
        wrapper: { type: "StackBase", props: {}, children: ["page"] },
        page: { type: "FormsAdmin", props: { title: "Forms", description: null } },
      },
      "wrapper",
    );

    expect(panelChromeFromSpec(panel)).toEqual({ title: "Forms", description: null });
  });

  it("returns null when the panel carries no copy, so merge leaves the shell's own title alone", () => {
    const panel = spec({ page: { type: "SchedulesAdmin", props: {} } }, "page");

    expect(panelChromeFromSpec(panel)).toBeNull();
    const shellProps = { title: "Admin", description: "Platform" };
    expect(mergeAdminShellWithPanelChrome(shellProps as never, panel)).toBe(shellProps);
  });

  it("overrides the shell title with the panel's, which is the copy-up this row is about", () => {
    const panel = spec(
      { page: { type: "AdminHome", props: { title: "Overview", description: "Start here" } } },
      "page",
    );

    expect(mergeAdminShellWithPanelChrome({ title: "Admin" } as never, panel)).toEqual({
      title: "Overview",
      description: "Start here",
    });
  });

  it("leaves the shell untouched when there is no panel at all", () => {
    const shellProps = { title: "Admin" };
    expect(mergeAdminShellWithPanelChrome(shellProps as never, null)).toBe(shellProps);
  });
});
