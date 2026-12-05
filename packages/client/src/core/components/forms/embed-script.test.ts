import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `packages/client/public/embed.js` â€” the RFC's one-line embed (RFC-FORM-003 Â§5.1).
 *
 * The test runs **the file that ships**, not a copy of its logic: the script is a classic IIFE with no exports, so it
 * is evaluated with a minimal fake DOM. That is the only way to keep "what the site owner pastes" and "what the tests
 * cover" the same artefact â€” a re-implemented model would pass while the shipped file did nothing.
 *
 * What is pinned: the iframe's URL/title/referrerpolicy, the `noname.form.redirect` receiver (source, origin and
 * absolute-URL checks), the popup entry and its session dismissal, and the injection placement (after the tag, or
 * into `data-target`).
 */

const SOURCE = readFileSync(new URL("../../../../public/embed.js", import.meta.url), "utf8");

const FORM_ORIGIN = "https://yogastore.example";
const HOST_ORIGIN = "https://shop.example";

interface FakeElement {
  tagName: string;
  attributes: Record<string, string>;
  style: Record<string, string>;
  children: FakeElement[];
  parentNode: FakeElement | null;
  nextSibling: FakeElement | null;
  /** A real iframe exposes its child window; the redirect receiver compares `event.source` against it. */
  contentWindow?: unknown;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  appendChild(child: FakeElement): FakeElement;
  insertBefore(child: FakeElement, before: FakeElement | null): FakeElement;
  addEventListener(type: string, handler: (event: unknown) => void): void;
  /** Every listener registered on this element, so a test can dispatch by hand. */
  listeners: Record<string, ((event: unknown) => void)[]>;
}

function element(tagName: string): FakeElement {
  const node: FakeElement = {
    tagName,
    attributes: {},
    style: {},
    children: [],
    parentNode: null,
    nextSibling: null,
    listeners: {},
    getAttribute(name) {
      return Object.hasOwn(node.attributes, name) ? (node.attributes[name] ?? null) : null;
    },
    setAttribute(name, value) {
      node.attributes[name] = String(value);
    },
    appendChild(child) {
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    insertBefore(child, before) {
      child.parentNode = node;
      const index = before ? node.children.indexOf(before) : -1;
      if (index < 0) node.children.push(child);
      else node.children.splice(index, 0, child);
      return child;
    },
    addEventListener(type, handler) {
      if (!node.listeners[type]) node.listeners[type] = [];
      node.listeners[type].push(handler);
    },
  };
  return node;
}

interface Harness {
  window: {
    location: { href: string; origin: string; assign: ReturnType<typeof vi.fn> };
    open: ReturnType<typeof vi.fn>;
    sessionStorage: {
      getItem: (key: string) => string | null;
      setItem: (key: string, value: string) => void;
    };
    console: { warn: ReturnType<typeof vi.fn> };
    addEventListener: (type: string, handler: (event: unknown) => void) => void;
    listeners: Record<string, ((event: unknown) => void)[]>;
    NonameForms?: {
      embed: (slug: string) => FakeElement;
      popup: (slug: string) => unknown;
      dismiss: (slug: string) => void;
      isDismissed: (slug: string) => boolean;
    };
  };
  document: {
    currentScript: FakeElement | null;
    body: FakeElement;
    createElement: (tag: string) => FakeElement;
    querySelector: (selector: string) => FakeElement | null;
    querySelectorAll: (selector: string) => FakeElement[];
    getElementsByTagName: (tag: string) => FakeElement[];
    addEventListener: (type: string, handler: (event: unknown) => void) => void;
    listeners: Record<string, ((event: unknown) => void)[]>;
  };
  store: Map<string, string>;
  created: FakeElement[];
  run: (attributes?: Record<string, string>) => void;
  dispatchMessage: (data: unknown, origin: string, source: unknown) => void;
}

/** A fresh page per test: the script installs one listener and injects one frame, so state must not leak. */
function harness(attributes: Record<string, string> = {}): Harness {
  const store = new Map<string, string>();
  const created: FakeElement[] = [];
  const body = element("body");
  const head = element("head");
  const script = element("script");
  script.setAttribute("src", `${FORM_ORIGIN}/embed.js`);
  script.setAttribute("data-form", "spring-intake");
  for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
  head.appendChild(script);

  const windowListeners: Record<string, ((event: unknown) => void)[]> = {};
  const documentListeners: Record<string, ((event: unknown) => void)[]> = {};

  const fakeWindow = {
    location: {
      href: `${HOST_ORIGIN}/landing`,
      origin: HOST_ORIGIN,
      assign: vi.fn(),
    },
    open: vi.fn(() => ({ closed: false })),
    sessionStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    },
    console: { warn: vi.fn() },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (!windowListeners[type]) windowListeners[type] = [];
      windowListeners[type].push(handler);
    },
    listeners: windowListeners,
  };

  const fakeDocument = {
    currentScript: script as FakeElement | null,
    body,
    listeners: documentListeners,
    createElement: (tag: string) => {
      const node = element(tag);
      // A browser creates the child browsing context with the element; the script compares `event.source` to it.
      if (tag === "iframe") node.contentWindow = { tag: "content-window" };
      created.push(node);
      return node;
    },
    querySelector: (selector: string) => {
      // Only the selectors the script actually uses: the frame it injected and `[data-noname-popup]` targets.
      const frameMatch = /^iframe\[data-noname-form="([^"]+)"\]$/.exec(selector);
      if (frameMatch) {
        return (
          body.children.find(
            (child) =>
              child.tagName === "iframe" && child.attributes["data-noname-form"] === frameMatch[1],
          ) ??
          head.children
            .flatMap((child) => child.children)
            .find(
              (child) =>
                child.tagName === "iframe" &&
                child.attributes["data-noname-form"] === frameMatch[1],
            ) ??
          null
        );
      }
      if (selector === "[data-noname-popup]") {
        return body.children.find((child) => "data-noname-popup" in child.attributes) ?? null;
      }
      return null;
    },
    querySelectorAll: (selector: string) =>
      selector === "[data-noname-popup]"
        ? body.children.filter((child) => "data-noname-popup" in child.attributes)
        : [],
    getElementsByTagName: (tag: string) => (tag === "script" ? [script] : []),
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      if (!documentListeners[type]) documentListeners[type] = [];
      documentListeners[type].push(handler);
    },
  };

  const run = (runAttributes: Record<string, string> = {}) => {
    // Re-point the current script at the requested attributes (each test states its own tag).
    for (const [name, value] of Object.entries(runAttributes)) script.setAttribute(name, value);
    fakeDocument.currentScript = script;
    new Function("window", "document", SOURCE)(fakeWindow, fakeDocument);
  };

  return {
    window: fakeWindow,
    document: fakeDocument,
    store,
    created,
    run,
    dispatchMessage: (data, origin, source) => {
      for (const handler of windowListeners.message ?? []) {
        handler({ data, origin, source });
      }
    },
  };
}

describe("embed.js â€” the RFC's one-line embed", () => {
  let page: Harness;

  beforeEach(() => {
    page = harness();
  });

  it("injects the iframe the share panel would have pasted, at the tag's own position", () => {
    page.run();
    const frame = page.created.find((node) => node.tagName === "iframe");
    expect(frame).toBeDefined();
    expect(frame?.attributes.src).toBe(`${FORM_ORIGIN}/f/spring-intake?mode=embed`);
    expect(frame?.attributes.title).toBe("Form");
    // The referrer policy is what lets the framed form learn the host origin and post its redirect back.
    expect(frame?.attributes.referrerpolicy).toBe("strict-origin-when-cross-origin");
    expect(frame?.attributes.loading).toBe("lazy");
    expect(frame?.style.height).toBe("640px");
    // Placement: a slot div inserted after the script tag, not at the end of the body.
    const head = page.document.currentScript?.parentNode;
    expect(head?.children[1]?.children[0]).toBe(frame);
  });

  it("honours data-target and data-height", () => {
    const slot = element("div");
    slot.setAttribute("id", "form-slot");
    page.document.body.appendChild(slot);
    // The script only knows the selectors it uses; give this page a target-aware querySelector.
    page.document.querySelector = (
      (original) => (selector: string) =>
        selector === "#form-slot" ? slot : original(selector)
    )(page.document.querySelector) as never;
    page.run({ "data-target": "#form-slot", "data-height": "900px" });
    const frame = page.created.find((node) => node.tagName === "iframe");
    expect(slot.children[0]).toBe(frame);
    expect(frame?.style.height).toBe("900px");
  });

  it("forwards noname.form.redirect from its own frame and origin only", () => {
    page.run();
    const frame = page.created.find((node) => node.tagName === "iframe");
    const contentWindow = frame?.contentWindow;

    // A message from another frame (or another origin) must not move the host page: that would be an open redirect.
    page.dispatchMessage(
      { type: "noname.form.redirect", url: "https://evil.example/steal" },
      FORM_ORIGIN,
      {},
    );
    page.dispatchMessage(
      { type: "noname.form.redirect", url: "https://evil.example/steal" },
      "https://evil.example",
      contentWindow,
    );
    // A non-absolute URL must not be followed either.
    page.dispatchMessage(
      { type: "noname.form.redirect", url: "/relative" },
      FORM_ORIGIN,
      contentWindow,
    );
    expect(page.window.location.assign).not.toHaveBeenCalled();

    page.dispatchMessage(
      { type: "noname.form.redirect", url: `${FORM_ORIGIN}/f/spring-intake/thanks` },
      FORM_ORIGIN,
      contentWindow,
    );
    expect(page.window.location.assign).toHaveBeenCalledWith(
      `${FORM_ORIGIN}/f/spring-intake/thanks`,
    );
  });

  it("opens the popup entry and remembers the dismissal for the session", () => {
    page.run({ "data-trigger": "popup" });
    page.window.NonameForms?.popup("spring-intake");
    expect(page.window.open).toHaveBeenCalledWith(
      `${FORM_ORIGIN}/f/spring-intake?mode=popup`,
      "noname-form-spring-intake",
      "width=520,height=720,noopener",
    );
    // The same form is not opened twice in one session: the dismissal is the RFC's "storage of dismissal".
    expect(page.window.NonameForms?.isDismissed("spring-intake")).toBe(true);
  });

  it("binds every data-noname-popup element to the popup trigger", () => {
    const button = element("button");
    button.setAttribute("data-noname-popup", "");
    page.document.body.appendChild(button);
    page.run({ "data-trigger": "popup" });
    expect(button.listeners.click?.length).toBe(1);
    button.listeners.click?.[0]?.({ preventDefault: () => {} });
    expect(page.window.open).toHaveBeenCalledTimes(1);
  });

  it("does nothing for a missing slug, and warns instead of throwing at page load", () => {
    page.run({ "data-form": "" });
    expect(page.created.filter((node) => node.tagName === "iframe")).toHaveLength(0);
    expect(page.window.console.warn).toHaveBeenCalled();
  });

  it("refuses a slug that is not a slug (it reaches a selector and a URL)", () => {
    page.run({ "data-form": 'x" onload="alert(1)' });
    expect(page.created.filter((node) => node.tagName === "iframe")).toHaveLength(0);
  });
});
