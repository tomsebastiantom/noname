/**
 * Noname form embed — the RFC's one-line entry point (RFC-FORM-003 §5.1):
 *
 *   <script src="https://<tenant-origin>/embed.js" data-form="spring-intake" async></script>
 *
 * What it does, and why each part is not optional:
 *
 * - **Injects the same iframe the share panel hands out**, at the script's own position (or into `data-target`).
 *   An iframe, not injecting our markup into the host page: the form stays on the tenant's origin, its CSS cannot
 *   fight the host's, and the host's scripts cannot read the visitor's answers.
 * - **Receives `noname.form.redirect`.** A framed form does not navigate itself (that would replace the host's page
 *   region with our thank-you page); it posts the absolute URL to the host and this listener follows it. The message
 *   is accepted only from *this* frame's window and *this* form's origin, and only for an absolute http(s) URL — a
 *   page's own origin cannot be redirected by a message it did not come from.
 * - **Carries the popup trigger.** A popup is the same embed with `?mode=popup`, opened on a click or on a trigger
 *   (`data-trigger="popup|auto|exit"`), with dismissal stored per session so a visitor is not asked twice.
 *
 * The file is deliberately dependency-free, framework-free, and served from the origin root. Its own logic is pinned
 * by `embed-script.test.ts`, which runs this exact file inside a fake DOM — so what ships is what is tested.
 */

const REDIRECT_MESSAGE = "noname.form.redirect";
const DISMISS_PREFIX = "noname.form.popup.";
/** The one popup size; a form is not a design surface and a resizable popup is a layout bug waiting to happen. */
const POPUP_FEATURES = "width=520,height=720,noopener";
const DEFAULT_HEIGHT = 640;
/**
 * The slug shape the platform mints (`slugify`): lowercase letters, digits and hyphens. Validating it here is not
 * decoration — the slug reaches a CSS selector and a URL, and a value with a quote in it would break both.
 */
const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;

/**
 * `document.currentScript` is the tag being executed. A script inserted by another script has no currentScript, so
 * the fallback finds the most recent embed tag instead of silently doing nothing.
 */
function currentTag() {
  if (document.currentScript) return document.currentScript;
  const tags = document.getElementsByTagName("script");
  for (let index = tags.length - 1; index >= 0; index -= 1) {
    const src = tags[index].getAttribute?.("src") ?? "";
    if (src.includes("embed.js")) return tags[index];
  }
  return null;
}

/** The attributes of this tag (read once; the tag does not change under us). */
const tag = currentTag();

function attribute(name) {
  return tag?.getAttribute?.(name) ?? "";
}

function storageGet(key) {
  try {
    return window.sessionStorage ? window.sessionStorage.getItem(key) : null;
  } catch {
    // A browser with storage disabled must still render the form; only the "do not ask twice" promise is lost.
    return null;
  }
}

function storageSet(key, value) {
  try {
    if (window.sessionStorage) window.sessionStorage.setItem(key, value);
  } catch {
    /* storage unavailable: dismissal cannot be remembered, which is harmless */
  }
}

/** The origin this script was served from: the form's origin, and the only origin its messages may come from. */
function scriptOrigin() {
  const src = attribute("src") || tag?.src || "";
  try {
    const url = new URL(src, window.location.href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function formUrl(origin, slug, mode) {
  const path = `/f/${encodeURIComponent(slug)}`;
  return `${origin}${path}${mode === "popup" ? "?mode=popup" : "?mode=embed"}`;
}

function dismissalKey(origin, slug) {
  return `${DISMISS_PREFIX}${origin}.${slug}`;
}

function isDismissed(origin, slug) {
  return storageGet(dismissalKey(origin, slug)) === "1";
}

function dismiss(origin, slug) {
  storageSet(dismissalKey(origin, slug), "1");
}

/**
 * The redirect receiver for one frame.
 *
 * Checks, in order: the message is ours; it came from this exact frame; it came from the form's origin; the target
 * is an absolute http(s) URL. Any of them missing and the host page is left alone — a listener that navigates on
 * any message is an open redirect with extra steps.
 */
function listenForRedirect(frame, origin) {
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || typeof data !== "object" || data.type !== REDIRECT_MESSAGE) return;
    if (event.origin !== origin) return;
    if (event.source !== frame.contentWindow) return;
    if (typeof data.url !== "string" || !/^https?:\/\//i.test(data.url)) return;
    window.location.assign(data.url);
  });
}

function placeFrame(frame) {
  const target = attribute("data-target");
  if (target) {
    let host = null;
    try {
      host = document.querySelector(target);
    } catch {
      // An invalid selector (`#a b:`) throws; a host page must not lose its form to a typo in an attribute.
      host = null;
    }
    if (host) {
      host.appendChild(frame);
      return;
    }
    // A selector that matched nothing is a paste error the site owner must see, not a form that loads nowhere.
    window.console?.warn(`[noname] data-target matched no element: ${target}`);
  }
  // Default: exactly where the tag sits, so pasting the line in a page puts the form in the page.
  if (tag?.parentNode) {
    const slot = document.createElement("div");
    slot.appendChild(frame);
    tag.parentNode.insertBefore(slot, tag.nextSibling);
    return;
  }
  document.body.appendChild(frame);
}

/** Injects the iframe and returns it. Idempotent per slug: a second call reuses the frame already on the page. */
function embed(slug, options = {}) {
  const origin = options.origin || scriptOrigin();
  if (!origin) throw new Error("noname: the embed script's origin could not be read");
  if (!SLUG.test(String(slug))) throw new Error("noname: data-form must be a form slug");

  const existing = document.querySelector(`iframe[data-noname-form="${slug}"]`);
  if (existing) return existing;

  const frame = document.createElement("iframe");
  frame.setAttribute("src", formUrl(origin, slug, "embed"));
  frame.setAttribute("title", options.title || attribute("data-title") || "Form");
  frame.setAttribute("loading", "lazy");
  // `strict-origin-when-cross-origin` is what lets the framed form read the host origin from `document.referrer`
  // and post its redirect back to it (never to "*").
  frame.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
  frame.setAttribute("data-noname-form", slug);
  const height = options.height || attribute("data-height") || DEFAULT_HEIGHT;
  frame.style.width = "100%";
  frame.style.height = /^\d+$/.test(String(height)) ? `${height}px` : String(height);
  frame.style.border = "0";

  placeFrame(frame);
  listenForRedirect(frame, origin);
  return frame;
}

/** Opens the popup entry — the same form, top-level, so it navigates itself and offers Close on success. */
function openPopup(slug, options = {}) {
  const origin = options.origin || scriptOrigin();
  if (!origin) throw new Error("noname: the embed script's origin could not be read");
  if (!SLUG.test(String(slug))) throw new Error("noname: a form slug is required");
  const name = `noname-form-${slug.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const opened = window.open(formUrl(origin, slug, "popup"), name, POPUP_FEATURES);
  if (options.remember !== false) dismiss(origin, slug);
  return opened;
}

/** Binds every `[data-noname-popup]` element to the popup. The global trigger is a click, not a second embed. */
function bindPopupTriggers(slug) {
  const triggers = document.querySelectorAll("[data-noname-popup]");
  for (const element of triggers) {
    element.addEventListener("click", (event) => {
      event?.preventDefault?.();
      openPopup(slug);
    });
  }
}

function triggerAutoPopup(slug, origin) {
  if (isDismissed(origin, slug)) return;
  const delay = Number.parseInt(attribute("data-delay"), 10);
  setTimeout(
    () => {
      // Re-checked at fire time: the visitor may have clicked the trigger (or another tab of the same session)
      // while the timer was pending.
      if (!isDismissed(origin, slug)) openPopup(slug);
    },
    Number.isNaN(delay) || delay < 0 ? 5000 : delay,
  );
}

function triggerExitPopup(slug, origin) {
  if (isDismissed(origin, slug)) return;
  document.addEventListener("mouseout", (event) => {
    // Exit intent, roughly: the pointer leaving through the top of the viewport. The heuristic is deliberately
    // crude — it is the RFC's "exit-intent trigger", not a behavioural model.
    if (!event || event.clientY > 0) return;
    if (isDismissed(origin, slug)) return;
    openPopup(slug);
  });
}

function bootstrap() {
  const slug = attribute("data-form");
  const origin = scriptOrigin();
  if (!slug || !origin || !SLUG.test(slug)) {
    // A bad tag is a paste error on the host page: warn and leave the page alone, never throw during parse — a
    // script that breaks the operator's site is worse than a form that did not appear.
    window.console?.warn(
      "[noname] embed.js needs data-form (a form slug) and an http(s) script origin",
    );
    return;
  }
  const trigger = attribute("data-trigger");
  if (trigger === "popup") {
    bindPopupTriggers(slug);
    // The tenant-global popup is "one popup, not one per form": the caller's form is the default target, and any
    // element carrying `data-noname-popup` opens it.
    window.NonameForms.popup = (overrideSlug) => openPopup(overrideSlug || slug);
    return;
  }
  if (trigger === "auto") {
    triggerAutoPopup(slug, origin);
    return;
  }
  if (trigger === "exit") {
    triggerExitPopup(slug, origin);
    return;
  }
  embed(slug);
}

window.NonameForms = {
  embed,
  popup: openPopup,
  open: openPopup,
  dismiss: (slug) => {
    const origin = scriptOrigin();
    if (origin && slug) dismiss(origin, slug);
  },
  isDismissed: (slug) => {
    const origin = scriptOrigin();
    return origin && slug ? isDismissed(origin, slug) : false;
  },
};

/**
 * Run the tag-driven bootstrap once the DOM is there.
 *
 * A tag in `<head>` used to bind nothing: `[data-noname-popup]` buttons have not been parsed yet, and the frame's
 * placement falls back to a `document.body` that does not exist. The API above is registered immediately (a page may
 * call `NonameForms.open` from its own code), and only the tag's own work waits for the document.
 */
function start() {
  try {
    bootstrap();
  } catch (error) {
    // A throw during bootstrap is a paste error on someone else's site: report it and leave their page alone.
    window.console?.warn("[noname] embed.js could not start:", error);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", start, { once: true });
} else {
  start();
}
