import type { BrowserSDKOptions } from "../types";

/**
 * The replay recorder's defaults and masking hooks, in one place.
 *
 * `init()` uses these values to construct the recorder and the admin replay panel reads the
 * resolved policy, so the "Recording & privacy" card can never disagree with the SDK that is
 * actually running. The text/mask classes are rrweb's class hooks, not copy.
 */
export const REPLAY_DEFAULTS = {
  sampleRate: 0.05,
  maskAllInputs: true,
  maxDurationMs: 600_000,
} as const;

/** Elements with this class have their text masked. */
export const REPLAY_MASK_TEXT_CLASS = "noname-mask";
/** Elements with this class are blocked from the recording. */
export const REPLAY_BLOCK_CLASS = "noname-block";
/** Elements with this class are ignored by the recording. */
export const REPLAY_IGNORE_CLASS = "noname-ignore";

/**
 * Input types masked even when `maskAllInputs` is off.
 *
 * rrweb defaults to `{ password: true }` when no `maskInputOptions` is supplied; passing the
 * object explicitly keeps password masking visible instead of relying on that fallback.
 */
export const REPLAY_ALWAYS_MASKED_INPUTS = { password: true } as const;

/** The effective replay privacy policy a deployment's SDK init applies. */
export interface ReplayPrivacyPolicy {
  /** Fraction of eligible browser sessions sampled for recording (0..1). */
  sampleRate: number;
  /** Whether all form input values are masked. */
  maskAllInputs: boolean;
  /** Input types masked regardless of `maskAllInputs`. */
  alwaysMaskedInputTypes: readonly string[];
  /** Maximum duration of one recording chunk, in milliseconds. */
  maxDurationMs: number;
  /** rrweb class hooks: text masking, blocking and ignoring. */
  maskTextClass: string;
  blockClass: string;
  ignoreClass: string;
}

/** Resolve the replay options exactly as `init()` will pass them to the recorder. */
export function resolveReplayPrivacyPolicy(
  replay?: BrowserSDKOptions["replay"],
): ReplayPrivacyPolicy {
  return {
    sampleRate: replay?.sampleRate ?? REPLAY_DEFAULTS.sampleRate,
    maskAllInputs: replay?.maskAllInputs ?? REPLAY_DEFAULTS.maskAllInputs,
    alwaysMaskedInputTypes: Object.keys(REPLAY_ALWAYS_MASKED_INPUTS),
    maxDurationMs: replay?.maxDurationMs ?? REPLAY_DEFAULTS.maxDurationMs,
    maskTextClass: REPLAY_MASK_TEXT_CLASS,
    blockClass: REPLAY_BLOCK_CLASS,
    ignoreClass: REPLAY_IGNORE_CLASS,
  };
}
