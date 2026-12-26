/** A json-render email element (data only; the renderer lives in the server). */
export type EmailElement = {
  type: string;
  props: Record<string, unknown>;
  children: readonly string[];
};

/**
 * The five-element frame every notification email spec repeats: html -> head(preview) + body(container -> content).
 *
 * The specs used to carry verbatim copies, and their greeting fallbacks had already drifted ("there" vs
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
