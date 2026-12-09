import { describe, expect, it } from "vitest";
import {
  MAX_REDIRECT_RULES,
  matchRedirect,
  normalizeRedirectPath,
  REDIRECT_DOCUMENT_TYPE,
  REDIRECT_MAP_KEY,
  redirectRulesOf,
  validateRedirectMap,
} from "./redirects";

/**
 * The redirect rule set (F4 D7 / L44).
 *
 * Every refusal here is a security boundary, not a preference: a target that is not a same-origin path is an open
 * redirect, and a path that resolves somewhere else is how an open redirect arrives disguised as a slug.
 */

function verdict(input: unknown) {
  return validateRedirectMap(input);
}

describe("redirect path normalisation", () => {
  it("keeps a plain path as the one key a rule and a request share", () => {
    expect(normalizeRedirectPath("/old-page")).toBe("/old-page");
    expect(normalizeRedirectPath("  /old-page  ")).toBe("/old-page");
    expect(normalizeRedirectPath("/old-page/")).toBe("/old-page");
    expect(normalizeRedirectPath("/old//page///")).toBe("/old/page");
    expect(normalizeRedirectPath("/")).toBe("/");
  });

  it("refuses a protocol-relative path even as a source", () => {
    // `//host` is a path only to a parser that has not looked at it; to a browser it is another origin.
    expect(normalizeRedirectPath("//old-page///")).toBeNull();
  });

  it("refuses every target that is not a same-origin path", () => {
    // Each case is an open redirect or a script: a reviewer must never see one, and the edge must never answer one.
    for (const refused of [
      "https://evil.example/x",
      "http://evil.example",
      "//evil.example/x",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "/\\evil.example",
      "/\tevil.example",
      "evil.example/x",
      "",
      "   ",
    ]) {
      expect(normalizeRedirectPath(refused), refused).toBeNull();
    }
  });

  it("refuses path-normalisation escapes", () => {
    // A stored target is a path the browser resolves elsewhere once the dots collapse.
    for (const refused of [
      "/old/../admin",
      "/old/./admin",
      "/../admin",
      "/%2e%2e/admin",
      "/old%2f..%2fadmin",
      "/old%5c..%5cadmin",
      "/old?next=/admin",
      "/old#fragment",
      "/%zz",
    ]) {
      expect(normalizeRedirectPath(refused), refused).toBeNull();
    }
  });

  it("lets a dot inside a segment through — only whole `.`/`..` segments are escapes", () => {
    expect(normalizeRedirectPath("/release-notes.v2")).toBe("/release-notes.v2");
  });
});

describe("redirect map validation", () => {
  it("normalises a valid map, which is what gets stored", () => {
    const result = verdict({
      rules: [
        { from: "/old-home/", to: "/", status: 301 },
        { from: "/old-about", to: "/about", status: 308, enabled: true },
        { from: "/old-faq", to: "/faq", status: 301, enabled: false },
      ],
    });
    expect(result.valid).toBe(true);
    expect(result.map).toEqual({
      rules: [
        { from: "/old-home", to: "/", status: 301, enabled: true },
        { from: "/old-about", to: "/about", status: 308, enabled: true },
        // A disabled rule is stored (the operator can see it) and never matches.
        { from: "/old-faq", to: "/faq", status: 301, enabled: false },
      ],
    });
  });

  it("refuses an external or escaping target with the rule index", () => {
    const result = verdict({
      rules: [
        { from: "/a", to: "/b", status: 301 },
        { from: "/b", to: "https://evil.example/b", status: 301 },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors?.join(" ")).toContain("rules.1.to");
    expect(result.errors?.join(" ")).toContain("open redirect");
  });

  it("refuses an external source too — a map keys paths, not URLs", () => {
    const result = verdict({ rules: [{ from: "//evil.example/a", to: "/b", status: 301 }] });
    expect(result.valid).toBe(false);
    expect(result.errors?.join(" ")).toContain("rules.0.from");
  });

  it("refuses duplicate sources instead of picking one silently", () => {
    const result = verdict({
      rules: [
        { from: "/old", to: "/a", status: 301 },
        { from: "/old/", to: "/b", status: 301 },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors?.join(" ")).toContain("already a redirect source");
  });

  it("refuses a self-redirect and a 302", () => {
    expect(verdict({ rules: [{ from: "/a/", to: "/a", status: 301 }] }).valid).toBe(false);
    expect(verdict({ rules: [{ from: "/a", to: "/b", status: 302 }] }).valid).toBe(false);
  });

  it("refuses no rules, too many rules and unknown members", () => {
    expect(verdict({ rules: [] }).valid).toBe(false);
    const many = Array.from({ length: MAX_REDIRECT_RULES + 1 }, (_, index) => ({
      from: `/old-${index}`,
      to: `/new-${index}`,
      status: 301 as const,
    }));
    expect(verdict({ rules: many }).valid).toBe(false);
    expect(verdict({ rules: [{ from: "/a", to: "/b", status: 301, note: "x" }] }).valid).toBe(
      false,
    );
    expect(verdict({ rules: [{ from: "/a", to: "/b", status: 301 }], extra: true }).valid).toBe(
      false,
    );
  });

  it("allows a two-hop chain and refuses a chain of three or more", () => {
    const twoHops = verdict({
      rules: [
        { from: "/a", to: "/b", status: 301 },
        { from: "/b", to: "/c", status: 301 },
      ],
    });
    expect(twoHops.valid).toBe(true);

    const threeHops = verdict({
      rules: [
        { from: "/a", to: "/b", status: 301 },
        { from: "/b", to: "/c", status: 301 },
        { from: "/c", to: "/d", status: 301 },
      ],
    });
    expect(threeHops.valid).toBe(false);
    expect(threeHops.errors?.join(" ")).toContain("chain of 3+ hops is refused");
  });

  it("refuses a loop rather than following it", () => {
    const result = verdict({
      rules: [
        { from: "/a", to: "/b", status: 301 },
        { from: "/b", to: "/a", status: 301 },
      ],
    });
    expect(result.valid).toBe(false);
    expect(result.errors?.join(" ")).toContain("redirect loop");
  });
});

describe("redirect matching", () => {
  const rules = verdict({
    rules: [
      { from: "/old-products", to: "/products", status: 301 },
      { from: "/old-sale", to: "/sale", status: 308 },
      { from: "/old-hidden", to: "/hidden", status: 301, enabled: false },
    ],
  }).map!.rules;

  it("matches a normalised request path with the configured status", () => {
    expect(matchRedirect(rules, "/old-products")).toEqual({ to: "/products", status: 301 });
    // The same rule answers for the spellings a browser sends: a trailing slash does not create a second page.
    expect(matchRedirect(rules, "/old-products//")).toEqual({ to: "/products", status: 301 });
    expect(matchRedirect(rules, "/old-sale/")).toEqual({ to: "/sale", status: 308 });
  });

  it("does not match a disabled rule, a different case or a prefix", () => {
    expect(matchRedirect(rules, "/old-hidden")).toBeNull();
    expect(matchRedirect(rules, "/Old-Products")).toBeNull();
    expect(matchRedirect(rules, "/old-products/extra")).toBeNull();
    expect(matchRedirect(rules, "/products")).toBeNull();
  });

  it("does not match an unsafe request path", () => {
    // A request path is a contract with the browser too: `//evil.example` is not a path a rule may answer.
    expect(matchRedirect(rules, "//evil.example/old-products")).toBeNull();
  });

  it("exposes the stored type and key constants the server and the edge both use", () => {
    expect(REDIRECT_DOCUMENT_TYPE).toBe("redirect");
    expect(REDIRECT_MAP_KEY).toBe("main");
  });
});

describe("reading a stored map", () => {
  it("answers the rules when the stored data is a valid map", () => {
    const rules = redirectRulesOf({ rules: [{ from: "/old", to: "/new", status: 301 }] });
    expect(rules).toEqual([{ from: "/old", to: "/new", status: 301, enabled: true }]);
  });

  it("answers null for a row that is not a valid map, so a reader cannot serve garbage", () => {
    expect(
      redirectRulesOf({ rules: [{ from: "/old", to: "https://evil.example", status: 301 }] }),
    ).toBeNull();
    expect(redirectRulesOf({})).toBeNull();
    expect(redirectRulesOf(null)).toBeNull();
  });
});
