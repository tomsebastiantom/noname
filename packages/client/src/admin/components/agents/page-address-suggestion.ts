/**
 * Deterministic page-address suggestions for the agent create composer.
 *
 * This module is deliberately not a model call and not the authority for a stored address. The user accepts
 * or edits the suggestion, and the server canonicalizes and revalidates the final value. It only turns a
 * free-form "build a landing page for X" request into a safe initial slug when the sentence makes the
 * subject unambiguous.
 */

const MAX_WORDS = 6;
const MAX_SLUG_LENGTH = 60;

const COMMAND_PREFIX =
  /^(?:(?:please|kindly)\s+)?(?:(?:can|could|would|will)\s+you\s+)?(?:(?:help\s+me\s+)?(?:build|create|make|design|draft|generate|write|produce|develop|set\s+up)\b(?:\s+me\b)?)\s*/i;
const LEADING_DETERMINER = /^(?:a|an|the|my|our|your|their|its)\s+/i;
const LEADING_FILLER =
  /^(?:short|simple|small|basic|clean|new|nice|beautiful|modern|responsive|professional|minimal|single)\s+/i;
const PAGE_NOUN = /(?:landing\s+page|homepage|home\s+page|web\s*site|website|site|page)\b/i;

export interface PageAddressSuggestionOptions {
  /** Caller-owned reservation policy (platform paths, reserved prefixes, …). */
  isReserved?: (path: string) => boolean;
  maxWords?: number;
  maxLength?: number;
}

function cleanText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function stripWrappingQuotes(value: string): string {
  return value.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, "");
}

/** Stop at punctuation or a clause that starts qualifying the subject. */
function cutClause(value: string): string {
  const cut = value.search(
    /[,.;:!?]|\s(?:with|that|which|where|including|featuring|and\s+also)\s/i,
  );
  return (cut >= 0 ? value.slice(0, cut) : value).trim();
}

function stripLeadingDeterminers(value: string): string {
  let result = value.trim();
  for (let index = 0; index < 2; index += 1) {
    result = result.replace(LEADING_DETERMINER, "");
  }
  return result;
}

function subjectFromPrompt(prompt: string): string | null {
  const text = cleanText(prompt);
  if (!text) return null;

  // "A landing page for/ about/ called X": the preposition introduces the page's subject.
  const marker = /\b(?:for|about|of|named|called)\s+(.+)$/i.exec(text);
  if (marker) {
    const phrase = stripWrappingQuotes(
      stripLeadingDeterminers(stripWrappingQuotes(cutClause(marker[1] ?? ""))),
    );
    const subject = phrase.replace(/['’]s\b/gi, "").trim();
    if (subject) return subject;
  }

  const hadCommand = COMMAND_PREFIX.test(text);
  let rest = hadCommand ? text.replace(COMMAND_PREFIX, "").trim() : text;
  rest = stripLeadingDeterminers(rest);
  for (let index = 0; index < 2; index += 1) {
    rest = rest.replace(LEADING_FILLER, "");
  }
  rest = stripLeadingDeterminers(rest);

  const nounIndex = rest.search(PAGE_NOUN);
  if (nounIndex > 0) {
    return stripWrappingQuotes(rest.slice(0, nounIndex).trim()) || null;
  }
  return null;
}

function slugifySubject(subject: string): string {
  return subject
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/['’]/g, "")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function boundedSlug(slug: string, maxWords: number, maxLength: number): string {
  const words = slug.split("-").filter(Boolean).slice(0, maxWords);
  let result = words.join("-");
  while (result.length > maxLength && words.length > 0) {
    words.pop();
    result = words.join("-");
  }
  return result.slice(0, maxLength).replace(/-+$/g, "");
}

/**
 * Suggest a page path from a prompt, or `null` when the subject is not clear.
 *
 * Deterministic by design: same prompt and options → same suggestion. The caller must still ask the user
 * to accept or edit the value and must still let the server canonicalize, reserve and validate the final
 * address.
 */
export function suggestPageAddress(
  prompt: string,
  options: PageAddressSuggestionOptions = {},
): string | null {
  if (typeof prompt !== "string") return null;
  const subject = subjectFromPrompt(prompt);
  if (!subject) return null;

  const maxWords = options.maxWords ?? MAX_WORDS;
  const maxLength = options.maxLength ?? MAX_SLUG_LENGTH;
  if (maxWords < 1 || maxLength < 1) return null;

  const slug = boundedSlug(slugifySubject(subject), maxWords, maxLength);
  if (!slug) return null;

  const path = `/${slug}`;
  return options.isReserved?.(path) ? null : path;
}
