import { z } from "zod";
import { isSafeRedirect } from "./form-logic";

/**
 * The `redirect` documents type (F4 D7): a site's old-path → new-path map, stored as data the edge reads.
 *
 * The map is a **document**, not an agent artifact, because a redirect list in a run's output is a document nobody
 * reads (the exact failure D7 rejected). One row of type `redirect` holds the whole map under one fixed key, the
 * same singleton shape `page_tree` uses for `main`.
 *
 * This module is the single rule set: the server's content-write validator, the agent's propose tool and the edge
 * matcher all import it. Two spellings of "is this target safe" would be two answers to the one question that
 * matters (open redirect, F4 §13).
 *
 * Precedent: Netlify `_redirects` lines and Next.js `redirects()` entries are data the edge reads; both refuse an
 * external destination, because a map with one is an open redirect with a review step.
 */

/** The documents `type` discriminator. The `documents.type` column is text, so this needs no migration. */
export const REDIRECT_DOCUMENT_TYPE = "redirect";

/**
 * The one row a site has: the map is a singleton, like `page_tree`'s `main`.
 *
 * A second map row would make "which rule wins" a storage-order question; one keyed row makes it a data question.
 */
export const REDIRECT_MAP_KEY = "main";

/** The only two statuses a permanent move may use: 301 and 308 differ on method preservation, not on intent. */
export const REDIRECT_STATUS_CODES = [301, 308] as const;

/** Bounds the map: a generated map is bounded like every other agent-produced collection. */
export const MAX_REDIRECT_RULES = 500;

/**
 * How many redirects a chain may engage before it is refused.
 *
 * A chain of 3+ hops is refused rather than followed (F4 §13): every hop is a request a client pays for, and a long
 * chain is usually a migration that will never be cleaned up. Two redirects in a row is the useful case (an old URL
 * points at a renamed URL that was itself renamed once).
 */
export const MAX_REDIRECT_CHAIN_HOPS = 2;

/** A path, not a URL: 2 KB is already absurd for a slug, and the bound keeps a stored map small. */
const MAX_PATH_LENGTH = 2048;

/** Percent-encoded separators and dots are how a "path" escapes the path: `/%2e%2e/x` and `/a%2fb` are refused. */
const ENCODED_SEPARATOR = /%(?:2f|5c)/i;
const ENCODED_DOT = /%2e/i;

export type RedirectStatus = (typeof REDIRECT_STATUS_CODES)[number];

/** One rule as stored: both paths normalised, `enabled` always present so a reader never has to guess. */
export interface RedirectRule {
  from: string;
  to: string;
  status: RedirectStatus;
  enabled: boolean;
}

/** The map, which is exactly the document's `data`. */
export interface RedirectMap {
  rules: RedirectRule[];
}

/** What a matched request answers. */
export interface RedirectMatch {
  to: string;
  status: RedirectStatus;
}

/**
 * One rule as authored: both paths are strings; `enabled` absent means enabled.
 *
 * `.strict()` on purpose — an unknown member is a proposal the reviewer cannot see the effect of, and zod strips
 * unknown keys by default, which would silently accept it.
 */
export const redirectRuleSchema = z
  .object({
    from: z.string().trim().min(1).max(MAX_PATH_LENGTH),
    to: z.string().trim().min(1).max(MAX_PATH_LENGTH),
    status: z.union([z.literal(301), z.literal(308)]),
    enabled: z.boolean().optional(),
  })
  .strict();

/** The stored shape: one to {@link MAX_REDIRECT_RULES} rules, nothing else. */
export const redirectMapSchema = z
  .object({
    rules: z.array(redirectRuleSchema).min(1).max(MAX_REDIRECT_RULES),
  })
  .strict();

/**
 * The **served** shape: what the origin hands the edge and what the edge caches.
 *
 * Two differences from the authored shape, both deliberate: `enabled` is required (the write path fills it, so a
 * reader never guesses), and zero rules is legal (a site with no published map is an ordinary answer, not a miss).
 */
export const servedRedirectMapSchema = z
  .object({
    rules: z
      .array(redirectRuleSchema.extend({ enabled: z.boolean() }).strict())
      .max(MAX_REDIRECT_RULES),
  })
  .strict();

/**
 * Canonicalise a same-origin path, or answer `null` when it is not one.
 *
 * One function for authored rules **and** incoming requests, so `/old/` and `/old` are the same key and a rule the
 * write path accepted is the rule the edge will match. The refusals are the security boundary:
 *
 * - absolute URLs and protocol-relative `//host` — an open redirect (the forms rule, `isSafeRedirect`);
 * - a scheme of any kind (`javascript:`, `data:`) — never a path, and the browser would execute it;
 * - a backslash or a control character — browsers normalise both into a separator, so `/<\t>/evil.com` becomes
 *   `//evil.com`;
 * - `?` or `#` — a rule keys a path; a query belongs to the target, not to the source;
 * - `.` / `..` segments, including percent-encoded ones — `/old/../admin` reads as a path but resolves elsewhere;
 * - percent-encoded separators — `%2f` is a slash a parser may decode after this check has passed.
 */
export function normalizeRedirectPath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value.length === 0 || value.length > MAX_PATH_LENGTH) return null;
  if (!isSafeRedirect(value)) return null;
  if (value.includes("?") || value.includes("#")) return null;
  if (ENCODED_SEPARATOR.test(value)) return null;

  // Decode once and apply the same checks to what a browser would see. `decodeURIComponent` throws on a malformed
  // escape, which is itself a refusal: the edge should not have to guess what `%zz` means.
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  if (!isSafeRedirect(decoded) || decoded.includes("?") || decoded.includes("#")) return null;
  if (ENCODED_DOT.test(value)) return null;
  for (const segment of decoded.split("/")) {
    if (segment === "." || segment === "..") return null;
  }

  const collapsed = value.replace(/\/{2,}/g, "/");
  return collapsed.length > 1 && collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
}

/** The verdict of validating a stored or proposed map. */
export interface RedirectMapVerdict {
  valid: boolean;
  errors?: string[];
  /** Present only when `valid`: the normalised map, which is what gets stored. */
  map?: RedirectMap;
}

/**
 * Validate a redirect map and normalise it, or name every reason it is refused.
 *
 * Errors carry the rule index and the field, because the same verdict is shown to a reviewer and fed back to the
 * model by the propose tool's bounded retry (F4 D4) — "invalid" without "which rule" is a retry that cannot succeed.
 */
export function validateRedirectMap(value: unknown): RedirectMapVerdict {
  const parsed = redirectMapSchema.safeParse(value);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues
        .slice(0, 8)
        .map((issue) => `${issue.path.join(".") || "rules"}: ${issue.message}`),
    };
  }

  const errors: string[] = [];
  const rules: RedirectRule[] = [];
  const sources = new Map<string, number>();

  for (const [index, rule] of parsed.data.rules.entries()) {
    const from = normalizeRedirectPath(rule.from);
    if (!from) {
      errors.push(
        `rules.${index}.from: '${rule.from}' is not a same-origin path (absolute URLs, '//', schemes, query strings and '..' escapes are refused)`,
      );
      continue;
    }
    const to = normalizeRedirectPath(rule.to);
    if (!to) {
      errors.push(
        `rules.${index}.to: '${rule.to}' is not a same-origin path — open redirects are refused, not reviewed`,
      );
      continue;
    }
    if (from === to) {
      errors.push(`rules.${index}: '${from}' redirects to itself`);
      continue;
    }
    const already = sources.get(from);
    if (already !== undefined) {
      errors.push(`rules.${index}.from: '${from}' is already a redirect source (rules.${already})`);
      continue;
    }
    sources.set(from, index);
    rules.push({ from, to, status: rule.status, enabled: rule.enabled !== false });
  }

  if (errors.length > 0) return { valid: false, errors };

  const targets = new Map(rules.map((rule) => [rule.from, rule.to]));
  for (const [index, rule] of rules.entries()) {
    const visited = new Set<string>([rule.from]);
    let current = rule.from;
    let hops = 0;
    while (targets.has(current)) {
      current = targets.get(current) as string;
      hops += 1;
      if (visited.has(current)) {
        errors.push(
          `rules.${index}: '${rule.from}' enters a redirect loop ('${current}' is already in the chain)`,
        );
        break;
      }
      visited.add(current);
      if (hops > MAX_REDIRECT_CHAIN_HOPS) {
        errors.push(
          `rules.${index}: '${rule.from}' is a chain of ${hops + 1} redirects — a chain of 3+ hops is refused`,
        );
        break;
      }
    }
  }

  if (errors.length > 0) return { valid: false, errors };
  return { valid: true, map: { rules } };
}

/** Read the rules out of stored data, or `null` when the stored row is not a valid map (a reader must not trust it). */
export function redirectRulesOf(value: unknown): RedirectRule[] | null {
  const verdict = validateRedirectMap(value);
  return verdict.valid && verdict.map ? verdict.map.rules : null;
}

/**
 * The rule a request path matches, or `null`.
 *
 * Exact matches only (both sides normalised): a prefix or splat rule can match a path nobody reviewed, which is the
 * failure mode a migration map exists to avoid. A disabled rule is stored but never matches.
 */
export function matchRedirect(
  rules: readonly RedirectRule[],
  pathname: string,
): RedirectMatch | null {
  const path = normalizeRedirectPath(pathname.split("?")[0]?.split("#")[0] ?? "");
  if (!path) return null;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.from === path) return { to: rule.to, status: rule.status };
  }
  return null;
}
