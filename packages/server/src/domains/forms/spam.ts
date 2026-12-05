import { type FormDefinition, identifyingAnswer } from "@noname/documents";
import { noteSwallowed } from "../../platform/swallowed";

/**
 * The spam stack (RFC-FORM-003 §4) — six layers, one verdict, one success response.
 *
 * The rule the whole file exists to enforce: **a tripped layer writes `status='spam'` and returns the same shape a
 * real submission gets.** A wall that announces itself is an invitation to tune against it, and the operator must
 * never lose a real response to a false positive — so heuristics start in `log` mode and a row marked `spam` is a
 * filter in the admin, never a delete.
 *
 * Layers, split by *when they can decide*:
 *
 * Before validation (this file's `evaluateSpam`), because a bot should not learn which field it got wrong:
 *   1. honeypot   — a hidden field a human cannot fill (always enforced)
 *   2. timing     — a form completed faster than a person can read (always enforced)
 *   3. captcha    — per-form toggle, verified server-side (off by default: it costs conversions)
 *   4. heuristics — link count / known phrases in free text (`log` unless the form says `enforce`)
 *
 * After validation (`isDuplicateAddress`), because a duplicate must not swallow a payload that failed validation —
 * the visitor needs the field error, not a silent spam row:
 *   5. duplicate  — the same normalized address on this form inside the window (enforced)
 *
 * The per-IP token bucket is deliberately **not** here: it runs before this stack in `submissions.service.ts`,
 * because a bucket that is exhausted answers "slow down" rather than pretending to have stored a submission.
 */

/** The transport control fields a browser sends beside the answers (`__hp`, `__clientKey`, …). */
export interface SpamControl {
  honeypot: string;
  elapsedMs: number;
  clientKey: string;
  /** The captcha widget's token; absent when the form has no captcha. */
  captchaToken?: string;
}

/**
 * Captcha verification, server-side (RFC-FORM-003 §4). A port because the provider is a deployment choice
 * (Turnstile by default, reCAPTCHA if the tenant already pays for it) and because the secret must never be in a
 * form: the composition root holds it.
 */
export interface FormCaptchaVerifier {
  verify(input: {
    orgId: string;
    provider: "turnstile" | "recaptcha";
    token: string;
    ipHash?: string;
  }): Promise<boolean>;
}

export interface SpamHeuristicsConfig {
  /** Answers longer than this many links are suspicious. Default 2. */
  maxLinks?: number;
}

export interface SpamEvaluationInput {
  definition: FormDefinition;
  /** The submitted answers, already stripped of control keys. */
  data: Record<string, unknown>;
  control: SpamControl;
  /** Per-form heuristic mode; `log` records the signals and keeps the row (the default). */
  heuristicMode: "log" | "enforce";
  /** Only present when the form turned a captcha on. */
  captcha?: {
    token: string | undefined;
    verify: (token: string) => Promise<boolean>;
  };
  /** Injected clock so a test can assert the timing floor without sleeping. */
  now: Date;
}

export interface SpamVerdict {
  /** The layer that decided the row is spam, or null when nothing rose above its threshold. */
  reason: string | null;
  /** Every signal observed, including the ones that only logged. Stored on `meta.spamSignals` for the operator. */
  signals: string[];
}

/** A form completed faster than this is a script (RFC-FORM-003 §4: 800 ms). */
export const MIN_FILL_MS = 800;
/** Duplicate suppression's window: the same address twice inside ten minutes is one person retrying or one bot. */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;
/** How many recent rows the duplicate check reads. Bounded: it is one indexed probe, not a scan. */
export const DUPLICATE_SCAN_LIMIT = 200;
export const MAX_LINKS_DEFAULT = 2;

/**
 * Phrases that have no business in a genuine answer. Deliberately a short list of unambiguous ones: a longer list
 * converts real leads into false positives, which the RFC rates as the worse failure (§11).
 */
const SPAM_PHRASES: readonly string[] = [
  "buy now",
  "seo services",
  "work from home",
  "crypto giveaway",
  "casino",
  "viagra",
  "buy followers",
  "click here to claim",
];

const LINK_RE = /https?:\/\//gi;

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** The address a duplicate check compares: the same identifying extraction the contact join uses. */
export function duplicateAddress(
  definition: FormDefinition,
  data: Record<string, unknown>,
): string | null {
  const answer = identifyingAnswer(definition, data);
  return answer.email ? normalizeEmail(answer.email) : (answer.phone?.trim() ?? null);
}

function countLinks(data: Record<string, unknown>): number {
  let total = 0;
  for (const value of Object.values(data)) {
    if (typeof value !== "string") continue;
    total += (value.match(LINK_RE) ?? []).length;
  }
  return total;
}

function matchedPhrase(data: Record<string, unknown>): string | null {
  for (const value of Object.values(data)) {
    if (typeof value !== "string") continue;
    const lowered = value.toLowerCase();
    for (const phrase of SPAM_PHRASES) {
      if (lowered.includes(phrase)) return phrase;
    }
  }
  return null;
}

/**
 * Runs the stack. Pure except for the injected captcha verifier; it never throws on user input — a captcha that
 * cannot be verified is a `captcha` verdict, not a 500 on a public form.
 */
export async function evaluateSpam(
  input: SpamEvaluationInput,
  config: SpamHeuristicsConfig = {},
): Promise<SpamVerdict> {
  const signals: string[] = [];

  if (input.control.honeypot.trim() !== "") {
    return { reason: "honeypot", signals: ["honeypot"] };
  }
  if (input.control.elapsedMs >= 0 && input.control.elapsedMs < MIN_FILL_MS) {
    return { reason: "too_fast", signals: ["too_fast"] };
  }

  if (input.captcha) {
    const token = input.captcha.token?.trim() ?? "";
    let passed = false;
    if (token !== "") {
      try {
        passed = await input.captcha.verify(token);
      } catch (cause) {
        // A provider outage must not become a form outage: the row is stored, the signal is visible — and the
        // failure is recorded, because a verifier that silently stops working is a captcha that stops existing.
        noteSwallowed("forms.spam.captcha", cause);
        signals.push("captcha_unavailable");
        passed = true;
      }
    }
    if (!passed) return { reason: "captcha", signals: [...signals, "captcha"] };
  }

  const links = countLinks(input.data);
  const maxLinks = config.maxLinks ?? MAX_LINKS_DEFAULT;
  if (links > maxLinks) signals.push("links");
  const phrase = matchedPhrase(input.data);
  if (phrase) signals.push(`phrase:${phrase}`);

  if (signals.length > 0 && input.heuristicMode === "enforce") {
    return { reason: "heuristics", signals };
  }
  // `log` mode: the row is stored as a submission and the signals travel with it, so a false positive can be
  // measured before it is allowed to delete anything.
  return { reason: null, signals };
}

/**
 * Duplicate suppression, run **after** validation (RFC-FORM-003 §4).
 *
 * A duplicate is decided on the normalized identifying answer against completed rows for the same form inside the
 * window. It deliberately runs after validation: a payload that failed validation must fail with the field named —
 * answering "submitted" for a row a bot sent twice would also hide a real visitor's error.
 */
export function isDuplicateAddress(
  definition: FormDefinition,
  data: Record<string, unknown>,
  recent: ReadonlyArray<{ data: Record<string, unknown> }>,
): boolean {
  const address = duplicateAddress(definition, data);
  if (!address) return false;
  return recent
    .slice(0, DUPLICATE_SCAN_LIMIT)
    .some((row) => duplicateAddress(definition, row.data) === address);
}
