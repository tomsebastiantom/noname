// @vitest-environment happy-dom
import { expandPermissions } from "@noname/auth";
import { adminAccountSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../../../auth/session-snapshot";
import type { AuthSessionStatus } from "../../../auth/team-users";
import { AccountAdminForm } from "./AccountAdminForm";

/**
 * The account page (ADMIN-ACCESS §5.3; L59): "who am I, and what can I do?"
 *
 * It is the caller's own surface, so it must work for a password, OIDC or MFA login with no extra read: identity,
 * role, openable areas and MFA state all come from the one `/session` answer (L57's DTO). The page is classified
 * `account: {}` — a storefront-only customer sees it too — so nothing here may depend on a staff permission.
 */
const hoisted = vi.hoisted(() => ({
  dispatches: [] as Array<{ action: string; params?: Record<string, unknown> }>,
  execute: undefined as
    ((binding: { action: string; params?: Record<string, unknown> }) => Promise<void>) | undefined,
  reads: [] as Array<{
    resolve: (status: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
  uploadOwnAvatar: undefined as
    ((file: File) => Promise<{ avatarUrl: string; version: string }>) | undefined,
  removeOwnAvatar: undefined as (() => Promise<void>) | undefined,
  uploaded: [] as File[],
  removals: 0,
  ownAvatar: { avatarUrl: null, version: null } as
    | {
        avatarUrl: string | null;
        version: string | null;
      }
    | Error,
  avatarReads: 0,
  abilities: [] as Array<{ id: string; label: string; href: string }>,
  fetchAvatar: undefined as ((url: string, init?: RequestInit) => Promise<Response>) | undefined,
  createObjectURL: undefined as ((blob: Blob) => string) | undefined,
  revokeObjectURL: undefined as ((url: string) => void) | undefined,
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({
    execute: async (binding: { action: string; params?: Record<string, unknown> }) => {
      hoisted.dispatches.push(binding);
      await hoisted.execute?.(binding);
    },
  }),
  useStateValue: () => undefined,
}));

vi.mock("../../../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/team-users")>();
  return {
    ...actual,
    fetchAuthSessionStatus: () =>
      new Promise<AuthSessionStatus>((resolve, reject) => {
        hoisted.reads.push({ resolve, reject });
      }),
    uploadOwnAvatar: (file: File) => {
      hoisted.uploaded.push(file);
      return hoisted.uploadOwnAvatar
        ? hoisted.uploadOwnAvatar(file)
        : Promise.resolve({ avatarUrl: "/avatar?v=new", version: "new" });
    },
    removeOwnAvatar: () => {
      hoisted.removals += 1;
      return hoisted.removeOwnAvatar ? hoisted.removeOwnAvatar() : Promise.resolve();
    },
    fetchOwnAvatar: async () => {
      hoisted.avatarReads += 1;
      if (hoisted.ownAvatar instanceof Error) throw hoisted.ownAvatar;
      return hoisted.ownAvatar;
    },
  };
});

vi.mock("../../../platform/admin-manifest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/admin-manifest")>();
  return {
    ...actual,
    adminNavLinks: () => hoisted.abilities,
    useAdminManifest: () => ({
      status: "ready",
      manifest: {
        orgType: "tenant",
        routes: [],
        panels: [],
        generatedAt: "",
        navigation: { menus: [] },
      },
      error: null,
    }),
  };
});

function accountSpecProps(): Record<string, unknown> {
  const spec = adminAccountSpec as {
    root: string;
    elements: Record<string, { type?: string; props?: Record<string, unknown> }>;
  };
  const panel = Object.values(spec.elements).find((element) => element.type === "AccountAdminForm");
  if (!panel?.props) throw new Error("the admin_account panel element has no props");
  return panel.props;
}

const ADMIN: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: true,
  mfaEnrolled: true,
  roles: ["admin"],
  permissions: [...expandPermissions(["admin"])],
  teamRole: "admin",
  email: "ada@example.com",
  displayName: "Ada Admin",
  avatarVisibility: "team",
  expiresAt: 1_800_000_000_000,
};

const EDITOR: AuthSessionStatus = {
  ...ADMIN,
  roles: ["editor"],
  permissions: [...expandPermissions(["editor"])],
  teamRole: "editor",
};

const CUSTOMER: AuthSessionStatus = {
  ...ADMIN,
  roles: ["customer"],
  permissions: [...expandPermissions(["customer"])],
  teamRole: null,
  mfaEnrolled: false,
  email: "shopper@example.com",
  displayName: "Sam Shopper",
};

let container: HTMLDivElement;
let root: Root;

async function renderPage(overrides: Record<string, unknown> = {}): Promise<void> {
  await act(async () => {
    root.render(
      <AccountAdminForm props={{ ...accountSpecProps(), ...overrides } as never} emit={() => {}} />,
    );
  });
}

async function settle(status: AuthSessionStatus): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.resolve(status);
    await Promise.resolve();
  });
}

async function failRead(error = new Error("HTTP 503")): Promise<void> {
  await act(async () => {
    for (const read of hoisted.reads) read.reject(error);
    await Promise.resolve();
  });
}

function inputByLabel(text: string): HTMLInputElement | null {
  const label = [...container.querySelectorAll("label")].find((candidate) =>
    (candidate.textContent ?? "").includes(text),
  );
  if (!label) return null;
  const id = label.getAttribute("for");
  return id ? (container.querySelector(`#${id}`) as HTMLInputElement | null) : null;
}

function buttonByText(text: string): HTMLButtonElement | null {
  return (
    ([...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === text,
    ) as HTMLButtonElement | undefined) ?? null
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-l59-token-csrf; Path=/; Secure";
  // The shared `/session` snapshot is module state; every test starts from a fresh read.
  invalidateSessionSnapshot();
  hoisted.dispatches = [];
  hoisted.reads = [];
  hoisted.execute = undefined;
  hoisted.uploadOwnAvatar = undefined;
  hoisted.removeOwnAvatar = undefined;
  hoisted.uploaded = [];
  hoisted.removals = 0;
  hoisted.ownAvatar = { avatarUrl: null, version: null };
  hoisted.avatarReads = 0;
  hoisted.abilities = [];
  hoisted.fetchAvatar = undefined;
  let sequence = 0;
  hoisted.createObjectURL = vi.fn(() => `blob:avatar-${++sequence}`);
  hoisted.revokeObjectURL = vi.fn();
  URL.createObjectURL = hoisted.createObjectURL as never;
  URL.revokeObjectURL = hoisted.revokeObjectURL as never;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (hoisted.fetchAvatar) return hoisted.fetchAvatar(url, init);
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { "content-type": "image/webp" },
      });
    }),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  invalidateSessionSnapshot();
  vi.unstubAllGlobals();
});

describe("AccountAdminForm identity", () => {
  it("renders initials, display name, email, role, store and MFA state from the session", async () => {
    await renderPage();
    await settle(ADMIN);

    expect(container.textContent).toContain("You");
    expect(container.textContent).toContain("Ada Admin");
    expect(container.textContent).toContain("ada@example.com");
    // Initials avatar, not an image (owner decision #3: initials now, upload later).
    expect(container.querySelector("[data-initials]")?.textContent).toBe("AA");
    expect(container.textContent).toContain("Store");
    expect(container.textContent).toContain("admin");
    expect(container.textContent).toContain("Enabled");
  });

  it("derives the initials from the email when the IdP has no name and shows the MFA-off state", async () => {
    await renderPage();
    await settle({ ...CUSTOMER, displayName: null });

    expect(container.querySelector("[data-initials]")?.textContent).toBe("SH");
    expect(container.textContent).toContain("shopper@example.com");
    expect(container.textContent).toContain("Off");
  });
});

describe("AccountAdminForm abilities", () => {
  it("lists the admin areas the session's permissions open, from the shared route table", async () => {
    hoisted.abilities = [{ id: "access", label: "Access", href: "/admin/settings/access" }];
    await renderPage();
    await settle(ADMIN);

    const abilities = container.querySelector("[data-account-abilities]")?.textContent ?? "";
    expect(abilities).toContain("Access");
  });

  it("gives an editor Content but not Access", async () => {
    hoisted.abilities = [{ id: "content", label: "Content", href: "/admin/content" }];
    await renderPage();
    await settle(EDITOR);

    const abilities = container.querySelector("[data-account-abilities]")?.textContent ?? "";
    expect(abilities).toContain("Content");
    expect(abilities).not.toContain("Access");
  });

  it("gives a storefront-only customer no admin areas because My account is the profile-menu destination", async () => {
    hoisted.abilities = [];
    await renderPage();
    await settle(CUSTOMER);

    expect(container.querySelector("[data-account-abilities]")).toBeNull();
    expect(container.textContent).toContain("No admin areas yet — ask a store admin for access.");
    expect(container.textContent).not.toContain("Account security");
    expect(container.textContent).not.toContain("Access");
  });
});

describe("AccountAdminForm notification preferences placement", () => {
  it("does not link out to the storefront notification preferences or inbox", async () => {
    await renderPage();
    await settle(ADMIN);

    const storefrontPrefs = container.querySelector<HTMLAnchorElement>(
      'a[href="/account/communication-preferences"]',
    );
    const storefrontInbox = container.querySelector<HTMLAnchorElement>(
      'a[href="/account/notifications"]',
    );
    expect(storefrontPrefs).toBeNull();
    expect(storefrontInbox).toBeNull();
    expect(container.textContent).not.toContain("Open notification preferences");
  });
});

describe("AccountAdminForm security and profile actions", () => {
  it("sends a password reset through the existing self-service request", async () => {
    await renderPage();
    await settle(ADMIN);

    await act(async () => {
      buttonByText("Send password reset")?.click();
      await Promise.resolve();
    });

    expect(hoisted.dispatches).toContainEqual({
      action: "requestPasswordReset",
      params: { email: "ada@example.com" },
    });
    // Security management is inline; the page no longer links to a second destination.
    const securityLink = [...container.querySelectorAll("a")].find(
      (anchor) => anchor.getAttribute("href") === "/admin/settings/security",
    );
    expect(securityLink).toBeUndefined();
  });

  it("saves the caller's own display name through updateOwnProfile", async () => {
    await renderPage();
    await settle(ADMIN);

    const input = inputByLabel("Display name");
    expect(input).toBeTruthy();
    await act(async () => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "Ada Lovelace");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await act(async () => {
      buttonByText("Save name")?.click();
      await Promise.resolve();
    });

    expect(hoisted.dispatches).toContainEqual({
      action: "updateOwnProfile",
      params: { displayName: "Ada Lovelace" },
    });
  });

  it("takes the identity section heading from the spec", async () => {
    await renderPage({ identitySectionTitle: "Profile" });
    await settle(ADMIN);

    expect(container.textContent).toContain("Profile");
  });

  it("shows the honest retry state, not a role message, when the session cannot be read", async () => {
    await renderPage();
    await failRead();

    expect(container.textContent).toContain("We couldn't check your access.");
    expect(container.textContent).toContain("Retry");
    expect(container.textContent).not.toContain("role");
    // Unavailable is not "still loading": no spinner sentence may outlive the failed read.
    expect(container.textContent).not.toContain("Loading your account");
  });

  it("shows the server's message when a write is refused", async () => {
    hoisted.execute = async (binding) => {
      if (binding.action === "updateOwnProfile") {
        throw new Error("Validation failed for displayName: too long");
      }
    };
    await renderPage();
    await settle(ADMIN);

    const input = inputByLabel("Display name");
    await act(async () => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "Ada Unsaved");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await act(async () => {
      buttonByText("Save name")?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Validation failed for displayName: too long");
  });

  it("re-reads /session after a successful save and takes the new name and initials from that read", async () => {
    await renderPage();
    await settle(ADMIN);
    expect(container.querySelector("[data-initials]")?.textContent).toBe("AA");
    const readsAtMount = hoisted.reads.length;

    const input = inputByLabel("Display name");
    await act(async () => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "Ada Lovelace");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await act(async () => {
      buttonByText("Save name")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    // The save is followed by a real read, not a re-render of the old answer.
    expect(hoisted.reads.length).toBeGreaterThan(readsAtMount);

    // The identity block must come from that read: the initial mark still says "AA" until the server answers...
    expect(container.querySelector("[data-initials]")?.textContent).toBe("AA");
    // ...and a new display name changes it. (A same-object resolve would pass the old weaker assertion while proving
    // nothing, which is exactly what this test used to pin.)
    await settle({ ...ADMIN, displayName: "Ada Lovelace" });

    expect(container.textContent).toContain("Ada Lovelace");
    expect(container.querySelector("[data-initials]")?.textContent).toBe("AL");
  });

  it("keeps an unsaved edit when a visibility revalidation replaces the session object", async () => {
    await renderPage();
    await settle(ADMIN);

    const input = inputByLabel("Display name");
    await act(async () => {
      if (input) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setter?.call(input, "Ada Unsaved");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });

    // The shared hook revalidates on tab focus; a **fresh object** for the same user (a real read never returns the
    // previous reference) must not erase typed text. Resolving the same object let React bail out of the re-render, so
    // the old test never exercised the reseed guard at all.
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    await act(async () => {
      for (const read of hoisted.reads) read.resolve({ ...ADMIN });
      await Promise.resolve();
    });

    expect(input?.value).toBe("Ada Unsaved");
  });
});

describe("AccountAdminForm avatar (L60/H1)", () => {
  const AVATAR_V1 = "/api/auth/yogastore/users/user-1/avatar?v=v1";
  const AVATAR_V2 = "/api/auth/yogastore/users/user-1/avatar?v=v2";

  function fileInput(): HTMLInputElement | null {
    return container.querySelector("[data-avatar-file-input]");
  }

  function image(): HTMLImageElement | null {
    return container.querySelector("img[data-avatar]") as HTMLImageElement | null;
  }

  function fetchMock(): ReturnType<typeof vi.fn> {
    return globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
  }

  async function flush(): Promise<void> {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  async function chooseFile(file: File): Promise<void> {
    const input = fileInput();
    if (!input) throw new Error("the avatar file input is not rendered");
    await act(async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [file] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  /**
   * The tab became visible: the shared session hook re-reads `/session`. Because the page keys its avatar read on the
   * session object, a new session re-reads `GET /me/avatar` too. This is the property the old session-carried
   * `avatarUrl` gave for free; H1 keeps it without putting media on the session.
   */
  async function revalidate(status: AuthSessionStatus): Promise<void> {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    await settle(status);
    await flush();
  }

  it("reads the self avatar resource, not /session, and fetches the image with the session header", async () => {
    hoisted.ownAvatar = { avatarUrl: AVATAR_V1, version: "v1" };
    await renderPage();
    await settle(ADMIN);
    await flush();

    expect(hoisted.avatarReads).toBe(1);
    // The browser image request carries the HttpOnly cookie; the client fetch adds only the CSRF header.
    const [url, init] = fetchMock().mock.calls[0] as [string, RequestInit];
    expect(url).toBe(AVATAR_V1);
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(new Headers(init.headers).get("x-csrf-token")).toBe("lane-l59-token-csrf");
    expect(hoisted.createObjectURL).toHaveBeenCalledTimes(1);
    expect(image()?.getAttribute("src")).toBe("blob:avatar-1");
    expect(container.querySelector("[data-initials]")).toBeNull();
  });

  it("keeps initials when the self resource has no avatar and makes no image request", async () => {
    await renderPage();
    await settle(ADMIN);
    await flush();

    expect(hoisted.avatarReads).toBe(1);
    expect(container.querySelector("[data-initials]")?.textContent).toBe("AA");
    expect(image()).toBeNull();
    expect(fetchMock()).not.toHaveBeenCalled();
  });

  it("shows an unavailable notice and no Upload control when the first self-avatar read fails", async () => {
    hoisted.ownAvatar = new Error("HTTP 500");
    await renderPage();
    await settle(ADMIN);
    await flush();

    // `unknown` is not `none`: the page must not offer Upload as if there were no photo.
    expect(buttonByText("Upload photo")).toBeNull();
    expect(fileInput()).toBeNull();
    expect(container.querySelector("[data-avatar-unavailable]")?.textContent).toContain(
      "check your current photo",
    );
    expect(buttonByText("Try again")).toBeTruthy();
  });

  it("retries after a failed first read and then offers Upload when the answer is 'none'", async () => {
    hoisted.ownAvatar = new Error("timeout");
    await renderPage();
    await settle(ADMIN);
    await flush();

    hoisted.ownAvatar = { avatarUrl: null, version: null };
    await act(async () => {
      buttonByText("Try again")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(buttonByText("Upload photo")).toBeTruthy();
    expect(fileInput()).toBeTruthy();
    expect(container.querySelector("[data-avatar-unavailable]")).toBeNull();
  });

  it("keeps the last known avatar when a refresh fails, and says it is unavailable", async () => {
    hoisted.ownAvatar = { avatarUrl: AVATAR_V1, version: "v1" };
    await renderPage();
    await settle(ADMIN);
    await flush();
    const v1ObjectUrl = image()?.getAttribute("src");

    hoisted.ownAvatar = new Error("offline");
    await revalidate({ ...ADMIN });

    // The known value is not replaced by "none": the image and its controls stay, with a notice.
    expect(image()?.getAttribute("src")).toBe(v1ObjectUrl);
    expect(buttonByText("Replace photo")).toBeTruthy();
    expect(buttonByText("Remove photo")).toBeTruthy();
    expect(container.querySelector("[data-avatar-unavailable]")?.textContent).toContain(
      "check your current photo",
    );
  });

  it("shows the uploaded version even when the follow-up self-avatar read fails", async () => {
    hoisted.ownAvatar = { avatarUrl: null, version: null };
    await renderPage();
    await settle(ADMIN);
    await flush();

    // The upload write succeeds and returns the new stable route; the refresh that follows fails.
    hoisted.ownAvatar = new Error("refresh failed");
    await chooseFile(new File([new Uint8Array([1, 2, 3])], "me.png", { type: "image/png" }));
    await flush();

    const [url] = fetchMock().mock.calls.at(-1) as [string];
    expect(url).toBe("/avatar?v=new");
    expect(image()?.getAttribute("src")).toMatch(/^blob:avatar-/);
    expect(buttonByText("Replace photo")).toBeTruthy();
    expect(container.querySelector("[data-avatar-unavailable]")?.textContent).toContain(
      "check your current photo",
    );
  });

  it("falls back to initials when the avatar image request is refused", async () => {
    hoisted.ownAvatar = { avatarUrl: AVATAR_V1, version: "v1" };
    hoisted.fetchAvatar = async () => new Response("no", { status: 401 });
    await renderPage();
    await settle(ADMIN);
    await flush();

    expect(image()).toBeNull();
    expect(container.querySelector("[data-initials]")?.textContent).toBe("AA");
  });

  it("falls back to initials when the fetched image cannot be decoded", async () => {
    hoisted.ownAvatar = { avatarUrl: AVATAR_V1, version: "v1" };
    await renderPage();
    await settle(ADMIN);
    await flush();

    const img = image();
    expect(img).toBeTruthy();
    await act(async () => {
      img?.dispatchEvent(new Event("error"));
      await Promise.resolve();
    });

    expect(container.querySelector("[data-initials]")?.textContent).toBe("AA");
  });

  it("recovers on the same instance after a failure: v1 error, v2 revalidation renders and revokes v1", async () => {
    hoisted.ownAvatar = { avatarUrl: AVATAR_V1, version: "v1" };
    await renderPage();
    await settle(ADMIN);
    await flush();
    const v1ObjectUrl = image()?.getAttribute("src") ?? "";
    expect(v1ObjectUrl).toMatch(/^blob:avatar-/);
    await act(async () => {
      image()?.dispatchEvent(new Event("error"));
      await Promise.resolve();
    });
    expect(container.querySelector("[data-initials]")).toBeTruthy();

    // A revalidation re-reads both /session and the self avatar resource; the new pointer is v2.
    hoisted.ownAvatar = { avatarUrl: AVATAR_V2, version: "v2" };
    await revalidate({ ...ADMIN });

    const [url] = fetchMock().mock.calls.at(-1) as [string];
    expect(url).toBe(AVATAR_V2);
    // The state resets per URL: the broken flag cleared, a new object URL exists, initials are gone.
    expect(image()?.getAttribute("src")).toMatch(/^blob:avatar-/);
    expect(image()?.getAttribute("src")).not.toBe(v1ObjectUrl);
    expect(container.querySelector("[data-initials]")).toBeNull();
    // The previous object URL is revoked when the URL changes, not leaked for the page's lifetime.
    expect(hoisted.revokeObjectURL).toHaveBeenCalledWith(v1ObjectUrl);
  });

  it("renders the replaced image after a failed first fetch, because a new URL is a new answer", async () => {
    hoisted.ownAvatar = { avatarUrl: AVATAR_V1, version: "v1" };
    hoisted.fetchAvatar = async () => {
      throw new Error("network down");
    };
    await renderPage();
    await settle(ADMIN);
    await flush();
    expect(container.querySelector("[data-initials]")).toBeTruthy();

    hoisted.fetchAvatar = undefined;
    hoisted.ownAvatar = { avatarUrl: AVATAR_V2, version: "v2" };
    await revalidate({ ...ADMIN });

    const [url] = fetchMock().mock.calls.at(-1) as [string];
    expect(url).toBe(AVATAR_V2);
    // The failed attempt created no object URL; the successful one did, and the image is shown again.
    expect(hoisted.createObjectURL).toHaveBeenCalledTimes(1);
    expect(image()?.getAttribute("src")).toMatch(/^blob:avatar-/);
    expect(container.querySelector("[data-initials]")).toBeNull();
  });

  it("offers upload to staff with no avatar", async () => {
    await renderPage();
    await settle(ADMIN);
    await flush();

    expect(buttonByText("Upload photo")).toBeTruthy();
    expect(buttonByText("Replace photo")).toBeNull();
    expect(buttonByText("Remove photo")).toBeNull();
    expect(fileInput()).toBeTruthy();
  });

  it("offers replace and remove once an avatar exists", async () => {
    hoisted.ownAvatar = { avatarUrl: AVATAR_V1, version: "v1" };
    await renderPage();
    await settle(ADMIN);
    await flush();

    expect(buttonByText("Replace photo")).toBeTruthy();
    expect(buttonByText("Remove photo")).toBeTruthy();
  });

  it("hides the avatar control from a storefront customer", async () => {
    await renderPage();
    await settle(CUSTOMER);
    await flush();

    expect(buttonByText("Upload photo")).toBeNull();
    expect(buttonByText("Replace photo")).toBeNull();
    expect(fileInput()).toBeNull();
    // Reads still see the deterministic mark.
    expect(container.querySelector("[data-initials]")?.textContent).toBe("SS");
  });

  it("words the visibility hint for the policy actually in force", async () => {
    await renderPage();
    await settle({ ...ADMIN, avatarVisibility: "public", expiresAt: 1_800_000_000_000 });
    await flush();
    expect(container.querySelector("[data-avatar-visibility-hint]")?.textContent).toContain(
      "public",
    );

    await act(async () => {
      root.unmount();
    });
    // A remount in the same document is a new page read; the previous test's snapshot must not answer it.
    invalidateSessionSnapshot();
    root = createRoot(container);
    await renderPage();
    await settle({ ...ADMIN, avatarVisibility: "team", expiresAt: 1_800_000_000_000 });
    await flush();
    expect(container.querySelector("[data-avatar-visibility-hint]")?.textContent).toContain(
      "signed-in members of this store",
    );
  });

  it("uploads the chosen file and re-reads the self avatar resource so the preview shows the new version", async () => {
    await renderPage();
    await settle(ADMIN);
    await flush();
    const readsAtMount = hoisted.avatarReads;
    const file = new File([new Uint8Array([1, 2, 3])], "me.png", { type: "image/png" });

    hoisted.ownAvatar = { avatarUrl: AVATAR_V2, version: "v2" };
    await chooseFile(file);

    expect(hoisted.uploaded).toHaveLength(1);
    expect(hoisted.uploaded[0]?.name).toBe("me.png");
    expect(container.textContent).toContain("Profile photo updated.");
    expect(hoisted.avatarReads).toBeGreaterThan(readsAtMount);
  });

  it("removes the avatar and re-reads the self avatar resource", async () => {
    hoisted.ownAvatar = { avatarUrl: AVATAR_V1, version: "v1" };
    await renderPage();
    await settle(ADMIN);
    await flush();
    const readsAtMount = hoisted.avatarReads;

    hoisted.ownAvatar = { avatarUrl: null, version: null };
    await act(async () => {
      buttonByText("Remove photo")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(hoisted.removals).toBe(1);
    expect(container.textContent).toContain("Profile photo removed.");
    expect(hoisted.avatarReads).toBeGreaterThan(readsAtMount);
  });

  it("shows the server's refusal when the upload is rejected", async () => {
    hoisted.uploadOwnAvatar = async () => {
      throw new Error("SVG avatars are not accepted. Upload a JPEG, PNG or WebP image.");
    };
    await renderPage();
    await settle(ADMIN);
    await flush();

    // Accepted client-side by type, so the refusal shown is the server's own sentence.
    await chooseFile(new File([new Uint8Array([1])], "photo.png", { type: "image/png" }));

    expect(container.textContent).toContain("SVG avatars are not accepted.");
  });

  it("refuses an oversized file before the request and says why", async () => {
    await renderPage();
    await settle(ADMIN);
    await flush();

    await chooseFile(
      new File([new Uint8Array(5 * 1024 * 1024 + 1)], "huge.jpg", { type: "image/jpeg" }),
    );

    expect(hoisted.uploaded).toHaveLength(0);
    expect(container.textContent).toContain("larger than 5 MB");
  });

  it("refuses a type the server would reject before the request", async () => {
    await renderPage();
    await settle(ADMIN);
    await flush();

    await chooseFile(new File([new Uint8Array([1])], "anim.gif", { type: "image/gif" }));

    expect(hoisted.uploaded).toHaveLength(0);
    expect(container.textContent).toContain("Choose a JPEG, PNG or WebP image.");
  });
});
