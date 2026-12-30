import type { ReplayPrivacyPolicy } from "@noname/browser-sdk";
import type { AdminComponentProps } from "@noname/catalog";
import { useId } from "react";
import { Button } from "../../../components/ui/button";
import { fillLabelTemplate } from "../../../lib/label-template";
import { AdminModalDialog } from "../shared/AdminModalDialog";

type ReplayPrivacyLabels = AdminComponentProps<"SessionReplayAdmin">;

function recordingIsActive(policy: ReplayPrivacyPolicy): boolean {
  return policy.enabled && policy.sampleRate > 0;
}

/**
 * The always-visible privacy posture next to the tabs. It states the three facts an operator checks at a glance
 * (recording, sampling, input masking) and opens the full policy in a dialog; an off or unmasked deployment is
 * amber inline rather than hidden behind the icon.
 */
export function RecordingPrivacyStatus({
  labels,
  policy,
  onOpen,
  triggerRef,
}: {
  labels: ReplayPrivacyLabels;
  policy: ReplayPrivacyPolicy | undefined;
  onOpen: () => void;
  triggerRef: { current: HTMLButtonElement | null };
}) {
  const active = policy ? recordingIsActive(policy) : false;
  const warning = policy ? !active || !policy.maskAllInputs : false;
  return (
    <div className="flex items-center gap-2 text-xs">
      {policy ? (
        <p
          className={
            warning
              ? "inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-300"
              : "inline-flex items-center gap-1.5 text-muted-foreground"
          }
        >
          <span
            aria-hidden="true"
            className={`text-[0.9em] leading-none ${
              warning ? "text-amber-500" : "text-emerald-500"
            }`}
          >
            ●
          </span>
          <span>
            {active ? labels.privacyStatusOnLabel : labels.privacyStatusOffLabel}
            {policy.enabled
              ? ` · ${fillLabelTemplate(labels.privacySampleShortTemplate, {
                  percent: Math.round(policy.sampleRate * 100),
                })}`
              : ""}
            {` · ${
              policy.maskAllInputs
                ? labels.privacyMaskAllInputsOnShortLabel
                : labels.privacyMaskAllInputsOffShortLabel
            }`}
          </span>
        </p>
      ) : null}
      <button
        ref={triggerRef}
        type="button"
        aria-label={labels.privacyInfoLabel}
        aria-haspopup="dialog"
        title={labels.privacyInfoLabel}
        onClick={onOpen}
        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="h-4 w-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <circle cx="8" cy="8" r="6.25" />
          <path d="M8 7.25v3.5" strokeLinecap="round" />
          <circle cx="8" cy="4.9" r="0.7" fill="currentColor" stroke="none" />
        </svg>
      </button>
    </div>
  );
}

/**
 * The full recording policy behind the info icon, shown in the shared admin modal shell (inert background,
 * focus on Close, contained Tab including the details summary, Escape close, focus returned to the trigger).
 */
export function RecordingPrivacyDialog({
  labels,
  policy,
  onOpenRetention,
  onClose,
  triggerRef,
}: {
  labels: ReplayPrivacyLabels;
  policy: ReplayPrivacyPolicy | undefined;
  onOpenRetention: () => void;
  onClose: () => void;
  triggerRef: { current: HTMLButtonElement | null };
}) {
  const titleId = useId();
  return (
    <AdminModalDialog
      labelledBy={titleId}
      panelClassName="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg border border-border bg-background text-sm text-foreground shadow-lg"
      onClose={onClose}
      triggerRef={triggerRef}
    >
      <div className="flex items-start justify-between gap-2 border-b p-4">
        <div className="space-y-1">
          <h2 id={titleId} className="text-base font-semibold">
            {labels.privacyTitle}
          </h2>
          <p className="text-xs text-muted-foreground">{labels.privacyDescription}</p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={onClose}>
          {labels.privacyDialogCloseLabel}
        </Button>
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto p-4">
        {policy ? (
          <>
            <div className="space-y-1">
              <p className="font-medium">
                {recordingIsActive(policy)
                  ? labels.privacyStatusOnLabel
                  : labels.privacyStatusOffLabel}
                {policy.enabled ? (
                  <>
                    {" · "}
                    {fillLabelTemplate(labels.privacySampleTemplate, {
                      percent: Math.round(policy.sampleRate * 100),
                    })}
                  </>
                ) : null}
              </p>
              {!policy.enabled ? (
                <p className="text-muted-foreground">{labels.privacyDisabledMessage}</p>
              ) : policy.sampleRate === 0 ? (
                <p className="text-muted-foreground">
                  {policy.zeroSamplingReason === "local-dev-host-only"
                    ? labels.privacyZeroSamplingLocalDevOnlyLabel
                    : labels.privacyZeroSamplingSampleRateLabel}
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <p className="font-medium">{labels.privacyMaskingTitle}</p>
              <p>
                {policy.maskAllInputs
                  ? labels.privacyMaskAllInputsOnLabel
                  : labels.privacyMaskAllInputsOffLabel}
              </p>
              {policy.alwaysMaskedInputTypes.includes("password") ? (
                <p>{labels.privacyPasswordAlwaysLabel}</p>
              ) : null}
              <details className="rounded-md border p-3 text-xs">
                <summary className="cursor-pointer font-medium">
                  {labels.privacyTechnicalDetailsLabel}
                </summary>
                <div className="mt-2 space-y-1 text-muted-foreground">
                  <p>
                    {fillLabelTemplate(labels.privacyMaskedInputTypesTemplate, {
                      types: policy.maskedInputTypes.join(", "),
                    })}
                  </p>
                  <p>{labels.privacyUnmaskedInputsNote}</p>
                  <p>
                    {fillLabelTemplate(labels.privacyTextMaskingTemplate, {
                      maskTextClass: policy.maskTextClass,
                      blockClass: policy.blockClass,
                      ignoreClass: policy.ignoreClass,
                    })}
                  </p>
                </div>
              </details>
            </div>
            <div className="space-y-1">
              <p className="font-medium">{labels.privacyCaptureTitle}</p>
              <p>{labels.privacyCaptureDescription}</p>
            </div>
            <div className="space-y-1">
              <p className="font-medium">{labels.privacyConsentTitle}</p>
              <p>{labels.privacyConfigurationDescription}</p>
              <p>
                {policy.privacy.respectDoNotTrack
                  ? labels.privacyDntRespectedLabel
                  : labels.privacyDntNotRespectedLabel}
              </p>
              <p>
                {policy.privacy.respectGlobalPrivacyControl
                  ? labels.privacyGpcRespectedLabel
                  : labels.privacyGpcNotRespectedLabel}
              </p>
              <p>
                {policy.privacy.excludeBots
                  ? labels.privacyBotsExcludedLabel
                  : labels.privacyBotsNotExcludedLabel}
              </p>
            </div>
          </>
        ) : (
          <p className="text-muted-foreground">{labels.privacyLoadingLabel}</p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t p-4">
        <Button type="button" size="sm" onClick={onOpenRetention}>
          {labels.privacyRetentionLinkLabel}
        </Button>
      </div>
    </AdminModalDialog>
  );
}
