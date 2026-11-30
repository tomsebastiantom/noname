/** json-render email specs for demo notification_email CMS entries. */
export const welcomeEmailSpec = {
  root: "html",
  elements: {
    html: { type: "Html", props: {}, children: ["head", "body"] },
    head: { type: "Head", props: {}, children: ["preview"] },
    preview: { type: "Preview", props: { text: "Welcome" }, children: [] },
    body: { type: "Body", props: {}, children: ["container"] },
    container: { type: "Container", props: {}, children: ["greeting", "line2"] },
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
  },
} as const;

export const agentTaskCompleteEmailSpec = {
  root: "html",
  elements: {
    html: { type: "Html", props: {}, children: ["head", "body"] },
    head: { type: "Head", props: {}, children: ["preview"] },
    preview: { type: "Preview", props: { text: "Agent task complete" }, children: [] },
    body: { type: "Body", props: {}, children: ["container"] },
    container: { type: "Container", props: {}, children: ["greeting", "heading", "summary"] },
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
  },
} as const;

/**
 * Operator alert: "someone submitted your form". Resolved by the shared trigger key in `./triggers.ts`.
 * Variables come from the forms fan-out: `form_title`, `respondent`.
 */
export const formSubmittedEmailSpec = {
  root: "html",
  elements: {
    html: { type: "Html", props: {}, children: ["head", "body"] },
    head: { type: "Head", props: {}, children: ["preview"] },
    preview: { type: "Preview", props: { text: "New form submission" }, children: [] },
    body: { type: "Body", props: {}, children: ["container"] },
    container: { type: "Container", props: {}, children: ["heading", "who", "hint"] },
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
  },
} as const;

/**
 * Respondent confirmation. A form opts in by setting `settings.confirmationTrigger` to the shared
 * `form-confirmation` key (`./triggers.ts`).
 * Variables: `name`, `form_title`.
 */
export const formConfirmationEmailSpec = {
  root: "html",
  elements: {
    html: { type: "Html", props: {}, children: ["head", "body"] },
    head: { type: "Head", props: {}, children: ["preview"] },
    preview: { type: "Preview", props: { text: "Thanks — we have your answer" }, children: [] },
    body: { type: "Body", props: {}, children: ["container"] },
    container: { type: "Container", props: {}, children: ["greeting", "thanks"] },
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
  },
} as const;
