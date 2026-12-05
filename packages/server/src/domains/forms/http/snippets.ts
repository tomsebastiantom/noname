import { FORM_EMBED_SCRIPT_PATH } from "../distribution";

/**
 * The copy-paste snippets for the share panel (RFC-FORM-003 §5.1) — HTML, composed in the HTTP layer.
 * The domain returns **URLs and paths**; markup belongs to the surface that renders it, so a future SDK or a printed
 * page reuses the same links without inheriting an iframe template. Two details are not decoration:
 *
 * - **the inline snippet ships its own listener.** The form posts a redirect message to the host instead of navigating
 *   the frame away, so without a receiver the embed's success redirect would silently do nothing. The listener checks
 *   `e.source === iframe.contentWindow` and `e.origin === data-origin` before navigating: the tenant origin is baked in
 *   from the request, so an unrelated frame cannot drive the host page.
 * - **`data-origin` is the tenant origin**, not `*`: the form posts to the host origin it read from
 *   `document.referrer`, and the listener only accepts messages whose `origin` is the form's own.
 */

export interface SnippetInput {
  /** The form's entry URL, absolute. */
  url: string;
  /** The origin the form is served from (the tenant's public origin) — the message's `e.origin`. */
  origin: string;
  formId: string;
}

/** `id` is per form; the value is also stripped to safe attribute text. */
function elementId(formId: string): string {
  return `noname-form-${formId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

export function iframeSnippet(input: SnippetInput): string {
  const id = elementId(input.formId);
  return [
    `<iframe id="${id}" src="${escapeAttribute(input.url)}" data-origin="${escapeAttribute(input.origin)}" title="Form" loading="lazy" style="width:100%;height:640px;border:0" referrerpolicy="strict-origin-when-cross-origin"></iframe>`,
    `<script>(function(){var f=document.getElementById(${jsString(id)});if(!f)return;window.addEventListener("message",function(e){var d=e.data;if(!d||d.type!==${jsString("noname.form.redirect")})return;if(e.origin!==f.dataset.origin)return;if(e.source!==f.contentWindow)return;if(typeof d.url!=="string"||!/^https?:\\/\\//i.test(d.url))return;window.location.assign(d.url);});})();</script>`,
  ].join("");
}

export function popupSnippet(input: SnippetInput): string {
  const name = elementId(input.formId);
  return `<button type="button" onclick="window.open(${jsAttributeString(input.url)}, ${jsAttributeString(name)}, 'width=520,height=720,noopener')">Open form</button>`;
}

/**
 * The RFC's one-line embed: `<script src="/embed.js" data-form="slug" async></script>`.
 *
 * The script is the **host page's** half of the protocol — it injects the same iframe the snippet above builds and
 * ships the `noname.form.redirect` receiver, including the source/origin checks — so a site owner pastes one line
 * instead of hand-editing markup they cannot debug. The origin is the tenant's public origin (the same one every
 * other link uses), and the slug is escaped for the attribute like any other value: it is operator input.
 *
 * `data-target` is deliberately absent here: the script injects next to its own tag by default, which is the
 * placement that needs no CSS selector and no second decision from the operator.
 */
export function embedScriptSnippet(input: { origin: string; slug: string }): string {
  const src = `${input.origin.replace(/\/+$/, "")}${FORM_EMBED_SCRIPT_PATH}`;
  return `<script src="${escapeAttribute(src)}" data-form="${escapeAttribute(input.slug)}" async></script>`;
}

/** HTML-attribute escaping: the URL and origin are ours, but an attribute is not the place to assume that. */
export function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * A single-quoted JavaScript string literal for an inline `<script>` block.
 *
 * HTML entities are **not** decoded inside `<script>`, so this must not entity-escape; a `</script>` inside the value
 * would end the block, so `<` and `>` become `\x3c`/`\x3e` (valid JS escapes that the parser never sees as markup).
 */
export function jsString(value: string): string {
  return `'${jsEscape(value)}'`;
}

/** The same literal inside an `onclick` attribute, where the HTML parser decodes entities before JS runs. */
export function jsAttributeString(value: string): string {
  return `'${escapeAttribute(jsEscape(value))}'`;
}

function jsEscape(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/</g, "\\x3c")
    .replace(/>/g, "\\x3e");
}
