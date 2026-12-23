// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserIdentity } from "./UserIdentity";

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("UserIdentity", () => {
  it("renders the resolved name and email, with the raw id as the tooltip", async () => {
    await act(async () => {
      root.render(
        <UserIdentity
          userId="404321864576401444"
          owner={{ displayName: "Ada Admin", email: "ada@zitadel.localhost" }}
          unknownUserLabel="Unknown user"
          copyUserIdLabel="Copy user ID"
        />,
      );
    });

    expect(container.textContent).toContain("Ada Admin");
    expect(container.textContent).toContain("ada@zitadel.localhost");
    expect(container.querySelector("[title]")?.getAttribute("title")).toBe("404321864576401444");
  });

  it("renders displayName only when the server withheld the email", async () => {
    await act(async () => {
      root.render(
        <UserIdentity
          userId="user-1"
          owner={{ displayName: "Ed Editor", email: null }}
          unknownUserLabel="Unknown user"
          copyUserIdLabel="Copy user ID"
        />,
      );
    });

    expect(container.textContent).toContain("Ed Editor");
    expect(container.querySelector("[title]")?.getAttribute("title")).toBe("user-1");
  });

  it("falls back to the raw id when no identity was resolved", async () => {
    await act(async () => {
      root.render(
        <UserIdentity
          userId="user-1"
          owner={null}
          unknownUserLabel="Unknown user"
          copyUserIdLabel="Copy user ID"
        />,
      );
    });

    expect(container.textContent).toContain("Unknown user");
    expect(container.querySelector("[title]")?.getAttribute("title")).toBe("user-1");
  });

  it("copies the raw owner id from the copy affordance", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    await act(async () => {
      root.render(
        <UserIdentity
          userId="404321864576401444"
          owner={{ displayName: "Ada Admin", email: "ada@zitadel.localhost" }}
          unknownUserLabel="Unknown user"
          copyUserIdLabel="Copy user ID"
        />,
      );
    });

    const button = container.querySelector("button");
    expect(button?.getAttribute("aria-label")).toBe("Copy user ID");
    await act(async () => {
      button?.click();
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("404321864576401444");
  });
});
