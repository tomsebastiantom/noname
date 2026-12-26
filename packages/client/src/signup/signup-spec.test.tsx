import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { SITE_LOCALES } from "@noname/documents";
import { LAYOUT_CATALOGUE, layoutEntry } from "@noname/layout-defaults";
import { createElement, Fragment, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { coreComponents } from "../core/components";
import { handlers } from "../platform/handlers";
import { ROUTE_TABLE } from "../platform-routes";
import { errorLabelFor } from "./SignupForm";

/**
 * G3, the client half: the signup page is a **catalogue layout**, not a hand-written route.
 *
 * The claim this file has to make good on is "the spec renders": the layout the edge serves is the one in
 * `LAYOUT_CATALOGUE`, every block it names is registered in the surface's component map, and rendering it
 * produces the copy the spec carries. A screenshot would prove today's pixels; this proves the wiring, which is
 * what silently disappears when a component is renamed or the layout is edited.
 *
 * `renderToStaticMarkup` rather than a DOM: the components are pure React, so the render itself is the evidence
 * and no browser is involved (the live walk is the coordinator's, from the merged SHA). The signup form now
 * reads its state through the catalog (`useActions`/`useStateStore`), so the spec is rendered inside the same
 * `JSONUIProvider` the page uses, with the production handler map.
 */

type SpecElement = { type?: unknown; props?: Record<string, unknown>; children?: string[] };

function elementsOf(spec: Record<string, unknown>): Record<string, SpecElement> {
  return (spec.elements ?? {}) as Record<string, SpecElement>;
}

/** Render the spec's element tree through the **real** registry components, in the spec's own order. */
function renderSpec(spec: Record<string, unknown>, root: string): string {
  const elements = elementsOf(spec);

  function renderElement(id: string): ReactNode {
    const element = elements[id];
    if (!element) throw new Error(`spec names a child that does not exist: ${id}`);
    const type = element.type;
    if (typeof type !== "string") throw new Error(`element ${id} has no type`);
    const Component = (coreComponents as Record<string, unknown>)[type];
    expect(Component, `${type} must be registered in coreComponents`).toBeTypeOf("function");
    // Rendered as a **component**, not called as a function: these blocks use hooks (a function call runs them
    // outside a component body and throws "Invalid hook call", which is what the first draft did).
    return createElement(
      Component as never,
      {
        props: element.props ?? {},
        // One Fragment child: a bare array would need keys, and the spec has no key vocabulary.
        children:
          (element.children ?? []).length > 0
            ? createElement(Fragment, null, ...(element.children ?? []).map(renderElement))
            : undefined,
        emit: () => {},
      } as never,
    );
  }

  const store = createStateStore({});
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  // The provider is the page's runtime; the empty component registry is fine because we render the element
  // tree directly and only the action/state context matters here.
  return renderToStaticMarkup(
    <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
      {renderElement(root) as ReactElement}
    </JSONUIProvider>,
  );
}

describe("the signup layout is spec-driven end to end", () => {
  const entry = layoutEntry("signup");
  const spec = entry?.spec as Record<string, unknown>;

  it("is a product layout with a route of its own", () => {
    expect(entry).toBeDefined();
    // Product-owned: every tenant's acquisition starts from the same page, like `login`.
    expect(entry?.owner).toBe("product");
    expect(entry?.renderAs).toBe("standalone");
    // Platform surface only: a customer's storefront must not offer "create another site".
    expect(entry?.surfaces).toEqual(["platform"]);
    const route = ROUTE_TABLE.find((candidate) => candidate.path === "/signup");
    expect(route).toMatchObject({ template: "signup", requiresAuth: false });
    expect(route?.prefix).toBeUndefined();
  });

  it("renders the spec through the registered components", () => {
    const markup = renderSpec(spec, String(spec.root));
    // The copy comes from the layout, not from the component: these strings exist only in `signupSpec`.
    expect(markup).toContain("Start your site");
    expect(markup).toContain("Work email");
    expect(markup).toContain("Site address");
    expect(markup).toContain("Default site language");
    expect(markup).toContain("Choose a language");
    expect(markup).toContain("Create my site");
    // The auth chrome is the same block `login` uses — the page is the platform's, not a bespoke screen.
    expect(Object.values(elementsOf(spec)).map((element) => element.type)).toEqual([
      "AuthLayout",
      "SignupForm",
    ]);
  });

  it("offers every supported site locale from the shared registry, with autonyms, and no implicit default", () => {
    const markup = renderSpec(spec, String(spec.root));
    // Every supported locale is selectable; the options are the registry's autonyms, not component literals.
    for (const locale of SITE_LOCALES) {
      expect(markup, locale.tag).toContain(`value="${locale.tag}"`);
      expect(markup, locale.tag).toContain(locale.autonym);
    }
    // The selector starts on the placeholder, so a submission cannot inherit an implied `en-US`.
    const selectTag = markup.match(/<select[^>]*id="signup-default-locale"[^>]*>/)?.[0] ?? "";
    expect(selectTag).toContain("required");
    expect(markup).toMatch(/<option value=""[^>]*>Choose a language<\/option>/);
  });

  it("carries the whole flow's copy in the spec, so no screen falls back to hardcoded prose", () => {
    const signup = elementsOf(spec).signup;
    const views = signup?.props?.views as Record<string, { fields: Record<string, unknown> }>;
    expect(Object.keys(views).sort()).toEqual(["checkEmail", "provisioning", "ready", "request"]);
    // Every current provisioning step must have its label in the spec; a future unknown name falls back to the
    // general status copy in the component instead of a blank row.
    expect(Object.keys(views.provisioning?.fields.steps as Record<string, unknown>).sort()).toEqual(
      [
        "directory",
        "eval_account",
        "identity",
        "invite",
        "layouts",
        "notification_templates",
        "site_locale",
      ],
    );
  });

  it("is the only catalogue entry that answers /signup", () => {
    const matching = LAYOUT_CATALOGUE.filter((layout) =>
      (layout.paths ?? []).some((path) => path.path === "/signup"),
    );
    expect(matching.map((layout) => layout.key)).toEqual(["signup"]);
  });
});

describe("signup error labels", () => {
  const views = (elementsOf((layoutEntry("signup")?.spec ?? {}) as Record<string, unknown>).signup
    ?.props?.views ?? {}) as Parameters<typeof errorLabelFor>[1];

  it("maps each actionable code to its own message rather than the generic one", () => {
    expect(errorLabelFor("SIGNUP_SLUG_TAKEN", views)).toBe(views.request.fields.slugTaken);
    expect(errorLabelFor("SIGNUP_SLUG_RESERVED", views)).toBe(views.request.fields.slugReserved);
    expect(errorLabelFor("SIGNUP_INVALID_EMAIL", views)).toBe(views.request.fields.invalidEmail);
    expect(errorLabelFor("SIGNUP_INVALID_SLUG", views)).toBe(views.request.fields.invalidSlug);
    // A default language the server rejects is a field-fixable refusal, not "something went wrong".
    expect(errorLabelFor("SIGNUP_INVALID_LOCALE", views)).toBe(views.request.fields.invalidLocale);
    expect(errorLabelFor("SIGNUP_INVALID_LOCALE", views)).not.toBe(
      views.request.fields.genericError,
    );
    // A rate limit is not a generic failure: "wait a minute" is actionable, "we could not start your site" reads like
    // an outage and invites the retry that makes the window worse.
    expect(errorLabelFor("SIGNUP_RATE_LIMITED", views)).toBe(views.request.fields.rateLimited);
    expect(errorLabelFor("SIGNUP_RATE_LIMITED", views)).not.toBe(views.request.fields.genericError);
    // The claim lost to a newer signup: the address is the actionable part ("use the newest email"), not "oops".
    expect(errorLabelFor("SIGNUP_SUPERSEDED", views)).toBe(views.request.fields.superseded);
  });
});
