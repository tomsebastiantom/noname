import { describe, expect, it } from "vitest";
import { overlayLoginBranding, readLoginBranding } from "./login-branding";

const loginSpec = () => ({
  root: "page",
  elements: {
    page: {
      type: "AuthLayout",
      props: { layout: "centered", brandTitle: "Noname", brandSubtitle: "Platform" },
      children: ["form"],
    },
    form: {
      type: "LoginForm",
      props: {
        logoUrl: null,
        footerText: null,
        views: { login: { title: "Welcome back", description: "Sign in to continue", fields: {} } },
      },
    },
  },
});

describe("overlayLoginBranding", () => {
  it("sets branding values without dropping other props", () => {
    const result = overlayLoginBranding(loginSpec(), {
      layout: "split",
      brandTitle: "Yoga Store",
      brandSubtitle: "Members",
      title: "Hello",
      subtitle: "Sign in",
      logoUrl: "https://cdn/logo.svg",
      footerText: "© Yoga",
    });

    expect(result.matched).toBe(true);
    expect(result.applied).toBe(true);

    const elements = result.spec.elements as Record<string, { props: Record<string, unknown> }>;
    expect(elements.page?.props).toMatchObject({
      layout: "split",
      brandTitle: "Yoga Store",
      brandSubtitle: "Members",
    });
    const formProps = elements.form?.props as {
      logoUrl: string;
      footerText: string;
      views: { login: { title: string; description: string; fields: unknown } };
    };
    expect(formProps.logoUrl).toBe("https://cdn/logo.svg");
    expect(formProps.footerText).toBe("© Yoga");
    expect(formProps.views.login.title).toBe("Hello");
    expect(formProps.views.login.description).toBe("Sign in");
    // Sibling view chrome survives the merge.
    expect(formProps.views.login.fields).toEqual({});
  });

  /**
   * Per-store failure wording: the store edits the sentence for a failure the client already classifies. Key-by-key
   * on purpose — saving one sentence must not drop the others, and `null` must restore the shipped wording.
   */
  it("overlays sign-in failure copy per key, without touching the other keys", () => {
    const spec = loginSpec();
    const elements = spec.elements as Record<string, { props: Record<string, unknown> }>;
    const formProps = elements.form?.props;
    if (!formProps) throw new Error("fixture lost its LoginForm");
    formProps.messages = {
      noSignInMethods: "No methods",
      errors: { refused: "Shipped refusal", generic: "Shipped generic" },
    };

    const set = overlayLoginBranding(spec, { errors: { refused: "Try once more" } });
    const afterSet = set.spec.elements as Record<string, { props: Record<string, unknown> }>;
    expect(afterSet.form?.props.messages).toEqual({
      noSignInMethods: "No methods",
      errors: { refused: "Try once more", generic: "Shipped generic" },
    });

    // `null` clears the override, so the product sentence applies again; the sibling override stays.
    const cleared = overlayLoginBranding(set.spec, { errors: { refused: null } });
    const afterClear = cleared.spec.elements as Record<string, { props: Record<string, unknown> }>;
    const clearedFormProps = afterClear.form?.props;
    if (!clearedFormProps) throw new Error("the overlay dropped the LoginForm");
    expect((clearedFormProps.messages as { errors: unknown }).errors).toEqual({
      generic: "Shipped generic",
    });

    // Reading a spec reports the store's copy, and `null` for a key it never set.
    expect(readLoginBranding(set.spec).errors).toEqual({
      refused: "Try once more",
      sessionExpired: null,
      unreachable: null,
      generic: "Shipped generic",
    });
  });

  it("returns the same spec when nothing would change", () => {
    const spec = loginSpec();
    const result = overlayLoginBranding(spec, {});

    expect(result.matched).toBe(true);
    expect(result.applied).toBe(false);
    expect(result.spec).toBe(spec);
  });

  it("treats an absent key as leave and null as clear", () => {
    const untouched = overlayLoginBranding(loginSpec(), { layout: undefined, title: undefined });
    expect(untouched.applied).toBe(false);
    expect(untouched.spec).toEqual(loginSpec());

    const cleared = overlayLoginBranding(loginSpec(), { brandTitle: null });
    expect(cleared.applied).toBe(true);
    const props = (cleared.spec.elements as Record<string, { props: Record<string, unknown> }>).page
      ?.props;
    expect(props?.brandTitle).toBeNull();
    // A key the patch does not name keeps its value.
    expect(props?.layout).toBe("centered");
  });

  it("reports matched=false when the spec has no login elements", () => {
    const result = overlayLoginBranding(
      { root: "main", elements: { main: { type: "Stack", props: {} } } },
      { brandTitle: "Yoga Store" },
    );

    expect(result.matched).toBe(false);
    expect(result.applied).toBe(false);
  });
});

describe("readLoginBranding", () => {
  it("reads back what the overlay wrote", () => {
    const overlay = overlayLoginBranding(loginSpec(), {
      layout: "split",
      brandTitle: "Yoga Store",
      brandSubtitle: "Members",
      title: "Hello",
      subtitle: "Sign in",
      logoUrl: "https://cdn/logo.svg",
      footerText: "© Yoga",
    });

    expect(readLoginBranding(overlay.spec)).toEqual({
      layout: "split",
      brandTitle: "Yoga Store",
      brandSubtitle: "Members",
      title: "Hello",
      subtitle: "Sign in",
      logoUrl: "https://cdn/logo.svg",
      footerText: "© Yoga",
      errors: { refused: null, sessionExpired: null, unreachable: null, generic: null },
    });
  });

  it("reports null for values the spec does not set", () => {
    expect(
      readLoginBranding({ root: "page", elements: { page: { type: "AuthLayout", props: {} } } }),
    ).toEqual({
      layout: null,
      brandTitle: null,
      brandSubtitle: null,
      title: null,
      subtitle: null,
      logoUrl: null,
      footerText: null,
      errors: { refused: null, sessionExpired: null, unreachable: null, generic: null },
    });
  });
});
