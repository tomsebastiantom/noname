import { welcomeEmailSpec } from "@noname/notification-defaults";
import { describe, expect, it } from "vitest";
import {
  agentReviewRequestedEmailSpec,
  agentTaskCompleteEmailSpec,
  formConfirmationEmailSpec,
  formSubmittedEmailSpec,
} from "./email-specs";

const specs = {
  welcome: welcomeEmailSpec,
  agentTaskComplete: agentTaskCompleteEmailSpec,
  agentReviewRequested: agentReviewRequestedEmailSpec,
  formSubmitted: formSubmittedEmailSpec,
  formConfirmation: formConfirmationEmailSpec,
} as const;

const FRAME_KEYS = ["html", "head", "preview", "body", "container"] as const;

describe("email frame", () => {
  it("gives every spec the same five-element frame", () => {
    for (const [name, spec] of Object.entries(specs)) {
      const keys = Object.keys(spec.elements);
      expect(keys.slice(0, FRAME_KEYS.length), name).toEqual([...FRAME_KEYS]);
    }
  });

  it("wires container children to the spec's own content", () => {
    for (const [name, spec] of Object.entries(specs)) {
      const frameKeys = new Set<string>(FRAME_KEYS);
      const content = Object.keys(spec.elements).filter((key) => !frameKeys.has(key));
      const container = spec.elements.container as { children: readonly string[] };

      expect(container.children, name).toEqual(content);
    }
  });

  it("keeps each preview text distinct", () => {
    const previews = Object.values(specs).map(
      (spec) => (spec.elements.preview as { props: { text: string } }).props.text,
    );

    expect(new Set(previews).size).toBe(previews.length);
  });

  it("names the greeting fallback at the call site", () => {
    // The four copies had already drifted ("there" vs "Hi"); the builder makes each choice explicit.
    const greetingFallback = (spec: typeof welcomeEmailSpec | typeof agentTaskCompleteEmailSpec) =>
      (spec.elements.greeting as { props: { text: { $fallback: string } } }).props.text.$fallback;

    expect(greetingFallback(welcomeEmailSpec)).toBe("there");
    expect(greetingFallback(agentTaskCompleteEmailSpec)).toBe("Hi");
  });
});
