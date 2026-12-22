/** json-render email specs for demo notification_email CMS entries. */

type EmailElement = {
  type: string;
  props: Record<string, unknown>;
  children: readonly string[];
};

/**
 * The five-element frame every email spec repeats: html → head(preview) + body(container → content).
 *
 * The four specs each carried a verbatim copy, and their greeting fallbacks had already drifted ("there" vs
 * "Hi") because there was nowhere to see them together. The frame is built once; each spec supplies only its
 * preview text and its content elements, so intent (including a fallback) is visible at the call site.
 */
export function emailFrame<const Content extends Record<string, EmailElement>>(
  preview: string,
  content: Content,
) {
  return {
    root: "html",
    elements: {
      html: { type: "Html", props: {}, children: ["head", "body"] },
      head: { type: "Head", props: {}, children: ["preview"] },
      preview: { type: "Preview", props: { text: preview }, children: [] },
      body: { type: "Body", props: {}, children: ["container"] },
      container: { type: "Container", props: {}, children: Object.keys(content) },
      ...content,
    },
  } as const;
}

export const welcomeEmailSpec = emailFrame("Welcome", {
  greeting: {
    type: "Text",
    props: { text: { $state: "/name", $fallback: "there" } },
    children: [],
  },
  line2: {
    type: "Text",
    props: { text: { $state: "/storeName", $fallback: "our store" } },
    children: [],
  },
} as const);

export const agentTaskCompleteEmailSpec = emailFrame("Agent task complete", {
  greeting: {
    type: "Text",
    props: { text: { $state: "/name", $fallback: "Hi" } },
    children: [],
  },
  heading: {
    type: "Heading",
    props: {
      as: "h2",
      text: { $state: "/taskName", $fallback: "Task complete" },
    },
    children: [],
  },
  summary: {
    type: "Text",
    props: { text: { $state: "/summary", $fallback: "" } },
    children: [],
  },
} as const);

/**
 * AR-AA-NOTIFY: review request for an agent run's drafts. Triggered by the shared
 * `agent-review-requested` key. Variables: `name`, `requester`, `runTitle`, `draftCount`,
 * `draftKinds`, `note`.
 */
export const agentReviewRequestedEmailSpec = emailFrame("Drafts ready for review", {
  greeting: {
    type: "Text",
    props: { text: { $state: "/name", $fallback: "Hi" } },
    children: [],
  },
  heading: {
    type: "Heading",
    props: {
      as: "h2",
      text: { $state: "/runTitle", $fallback: "Drafts ready for review" },
    },
    children: [],
  },
  summary: {
    type: "Text",
    props: {
      text: {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: json-render `$template` state reference, resolved by the renderer, not by JS.
        $template: "${/requester} requested ${/draftCount} draft(s): ${/draftKinds}.",
      },
    },
    children: [],
  },
  note: {
    type: "Text",
    props: { text: { $state: "/note", $fallback: "" } },
    children: [],
  },
  hint: {
    type: "Text",
    props: { text: "Open Agents → Review to approve or apply the drafts." },
    children: [],
  },
} as const);

/**
 * Operator alert: "someone submitted your form". Resolved by the shared trigger key in `./triggers.ts`.
 * Variables come from the forms fan-out: `form_title`, `respondent`.
 */
export const formSubmittedEmailSpec = emailFrame("New form submission", {
  heading: {
    type: "Heading",
    props: {
      as: "h2",
      text: { $state: "/form_title", $fallback: "A form was submitted" },
    },
    children: [],
  },
  who: {
    type: "Text",
    props: { text: { $state: "/respondent", $fallback: "Someone" } },
    children: [],
  },
  hint: {
    type: "Text",
    props: { text: "Open Forms → Submissions to read the answer." },
    children: [],
  },
} as const);

/**
 * Respondent confirmation. A form opts in by setting `settings.confirmationTrigger` to the shared
 * `form-confirmation` key (`./triggers.ts`).
 * Variables: `name`, `form_title`.
 */
export const formConfirmationEmailSpec = emailFrame("Thanks — we have your answer", {
  greeting: {
    type: "Text",
    props: { text: { $state: "/name", $fallback: "Hi" } },
    children: [],
  },
  thanks: {
    type: "Text",
    props: {
      text: {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: json-render `$template` state reference, resolved by the renderer, not by JS.
        $template: "Thanks for your answer to ${/form_title}. We will be in touch.",
      },
    },
    children: [],
  },
} as const);
