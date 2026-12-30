import type { BrowserSDKOptions } from "../types";

/**
 * The replay recorder's defaults and masking hooks, in one place.
 *
 * `init()` uses these values to construct the recorder and the admin replay panel reads the
 * resolved policy, so the "Recording & privacy" status and dialog can never disagree with the SDK
 * that is actually running. The text/mask classes are rrweb's class hooks, not copy.
 */
export const REPLAY_DEFAULTS = {
  enabled: true,
  sampleRate: 0.05,
  maskAllInputs: true,
  maxDurationMs: 600_000,
} as const;

/** Elements with this class have their text masked. */
export const REPLAY_MASK_TEXT_CLASS = "noname-mask";
/** Elements with this class are blocked from the recording. */
export const REPLAY_BLOCK_CLASS = "noname-block";
/**
 * Elements with this class are skipped by rrweb's input-event observer.
 *
 * rrweb 2.1 uses `ignoreClass` only for input events; text and DOM mutations inside these
 * elements are still recorded. Use the mask/block classes for text and DOM hiding.
 */
export const REPLAY_IGNORE_CLASS = "noname-ignore";

/**
 * Input types masked even when `maskAllInputs` is off.
 *
 * rrweb defaults to `{ password: true }` when no `maskInputOptions` is supplied; passing the
 * object explicitly keeps password masking visible instead of relying on that fallback.
 */
export const REPLAY_ALWAYS_MASKED_INPUTS = { password: true } as const;

/**
 * The explicit rrweb `maskInputOptions` used when input masking is on.
 *
 * rrweb's `maskAllInputs: true` hard-codes a narrower list and ignores `maskInputOptions`
 * (`hidden` and `file` are not in that list, and hidden values serialize). The SDK therefore
 * passes this explicit map with `maskAllInputs: false`, extending the list to hidden/file so
 * their values are masked too. Checkbox/radio checked state is outside this option map.
 */
export const REPLAY_MASK_INPUT_OPTIONS: Record<string, boolean> = {
  color: true,
  date: true,
  "datetime-local": true,
  email: true,
  month: true,
  number: true,
  range: true,
  search: true,
  tel: true,
  text: true,
  time: true,
  url: true,
  week: true,
  textarea: true,
  select: true,
  password: true,
  hidden: true,
  file: true,
};

/** Effective rrweb mask options for a host's `maskAllInputs` choice. */
export function resolveReplayMaskInputOptions(maskAllInputs: boolean): Record<string, boolean> {
  return maskAllInputs ? { ...REPLAY_MASK_INPUT_OPTIONS } : { ...REPLAY_ALWAYS_MASKED_INPUTS };
}

/** Why a deployment is sampling no replay sessions. */
export type ReplayZeroSamplingReason =
  "replay-disabled" | "local-dev-host-only" | "deployment-zero-sample-rate";

/** How the SDK treats per-visitor privacy signals and automated browsers. */
export interface ReplayPrivacySignals {
  respectDoNotTrack: boolean;
  respectGlobalPrivacyControl: boolean;
  excludeBots: boolean;
}

/** The effective replay privacy policy a deployment's SDK init applies. */
export interface ReplayPrivacyPolicy {
  /** Whether the deployment enables replay (the SDK constructs a recorder when sampled). */
  enabled: boolean;
  /** Fraction of eligible browser sessions sampled for recording (0..1). */
  sampleRate: number;
  /** Why sampling is 0%, or null when sampling is enabled. */
  zeroSamplingReason: ReplayZeroSamplingReason | null;
  /** Whether host input masking is on. */
  maskAllInputs: boolean;
  /** Input types masked regardless of `maskAllInputs`. */
  alwaysMaskedInputTypes: readonly string[];
  /** The explicit rrweb maskInputOptions init passes. */
  maskInputOptions: Record<string, boolean>;
  /** The input types whose values are masked under this policy. */
  maskedInputTypes: readonly string[];
  /** Maximum duration of one recording chunk, in milliseconds. */
  maxDurationMs: number;
  /** rrweb class hooks: text masking, blocking and ignoring. */
  maskTextClass: string;
  blockClass: string;
  ignoreClass: string;
  /** Privacy signals the SDK init honours. */
  privacy: ReplayPrivacySignals;
}

/** Resolve the replay options exactly as `init()` will pass them to the recorder. */
export function resolveReplayPrivacyPolicy(
  replay?: BrowserSDKOptions["replay"],
  privacy?: BrowserSDKOptions["privacy"],
  zeroSamplingReason?: ReplayZeroSamplingReason,
): ReplayPrivacyPolicy {
  const enabled = replay?.enabled !== false;
  const sampleRate = replay?.sampleRate ?? REPLAY_DEFAULTS.sampleRate;
  const maskAllInputs = replay?.maskAllInputs ?? REPLAY_DEFAULTS.maskAllInputs;
  const maskInputOptions = resolveReplayMaskInputOptions(maskAllInputs);
  return {
    enabled,
    sampleRate,
    zeroSamplingReason:
      sampleRate === 0
        ? enabled
          ? (zeroSamplingReason ?? "deployment-zero-sample-rate")
          : "replay-disabled"
        : null,
    maskAllInputs,
    alwaysMaskedInputTypes: Object.keys(REPLAY_ALWAYS_MASKED_INPUTS),
    maskInputOptions,
    maskedInputTypes: Object.keys(maskInputOptions),
    maxDurationMs: replay?.maxDurationMs ?? REPLAY_DEFAULTS.maxDurationMs,
    maskTextClass: REPLAY_MASK_TEXT_CLASS,
    blockClass: REPLAY_BLOCK_CLASS,
    ignoreClass: REPLAY_IGNORE_CLASS,
    privacy: {
      respectDoNotTrack: privacy?.respectDNT !== false,
      respectGlobalPrivacyControl: privacy?.respectGPC !== false,
      excludeBots: true,
    },
  };
}
