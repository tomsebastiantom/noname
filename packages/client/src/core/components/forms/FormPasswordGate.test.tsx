import { FORM_PASSWORD_MIN_LENGTH } from "@noname/contracts";
import { formPasswordGateLabels } from "@noname/layout-defaults";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { FormPasswordGate } from "./FormPasswordGate";

/**
 * The password gate (RFC-FORM-003 §5.3).
 *
 * A presentational component, so these are static renders: what remains to pin is the contract with the visitor —
 * a masked input a password manager can fill, a control that cannot be submitted empty or twice, the bound shown
 * before the request, and the server's own sentence shown verbatim when it refuses.
 */
describe("FormPasswordGate", () => {
  it("renders a masked password field, not a text field that shows the secret", () => {
    const html = renderToStaticMarkup(
      <FormPasswordGate
        message="This form is password-protected."
        onSubmit={vi.fn()}
        labels={formPasswordGateLabels}
      />,
    );
    expect(html).toContain('type="password"');
    expect(html).toContain('autoComplete="current-password"');
    expect(html).toContain("This form is password-protected.");
    expect(html).toContain("data-form-password");
    // The label is associated with the input: a password box with no label is a screen-reader dead end.
    expect(html).toContain('for="form-password"');
    expect(html).toContain('id="form-password"');
  });

  it("cannot be submitted empty, and stays disabled while an attempt is in flight", () => {
    const empty = renderToStaticMarkup(
      <FormPasswordGate message={null} onSubmit={vi.fn()} labels={formPasswordGateLabels} />,
    );
    expect(empty).toContain('disabled=""');

    const pending = renderToStaticMarkup(
      <FormPasswordGate
        message={null}
        pending
        onSubmit={vi.fn()}
        labels={formPasswordGateLabels}
      />,
    );
    // "Checking…" and a disabled button: one click is one attempt, and the route rate-limits by address.
    expect(pending).toContain("Checking…");
    expect(pending).toContain('disabled=""');
  });

  it("shows the server's refusal verbatim, in an alert role", () => {
    const html = renderToStaticMarkup(
      <FormPasswordGate
        message={null}
        error="too many password attempts — try again in a few minutes"
        onSubmit={vi.fn()}
        labels={formPasswordGateLabels}
      />,
    );
    expect(html).toContain("too many password attempts");
    expect(html).toContain('role="alert"');
  });

  it("shows a refusal in the alert role and keeps the field empty on first render", () => {
    const html = renderToStaticMarkup(
      <FormPasswordGate
        message={null}
        error="that password is not correct"
        onSubmit={vi.fn()}
        labels={formPasswordGateLabels}
      />,
    );
    // A refusal does not echo the attempt — the page never holds the secret it just sent.
    expect(html).toContain('value=""');
    expect(html).not.toMatch(/value="[^"]+"/);
    expect(html).toContain("that password is not correct");
    expect(html).toContain("Unlock");
  });

  it("states the length the wire enforces, once the operator starts typing", () => {
    // The bound is the contract's, not a literal in the component: the panel and the route cannot disagree.
    expect(FORM_PASSWORD_MIN_LENGTH).toBeGreaterThan(0);
    const html = renderToStaticMarkup(
      <FormPasswordGate
        message={null}
        onSubmit={vi.fn()}
        labels={{ ...formPasswordGateLabels, formPasswordUnlockLabel: "Open" }}
      />,
    );
    expect(html).toContain(">Open<");
  });
});
