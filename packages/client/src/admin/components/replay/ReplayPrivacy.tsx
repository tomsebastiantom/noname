import type { ReplayPrivacyPolicy } from "@noname/browser-sdk";
import type { AdminComponentProps } from "@noname/catalog";
import { type KeyboardEvent, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../../components/ui/button";
import { fillLabelTemplate } from "../../../lib/label-template";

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
 * The full recording policy behind the info icon. It stays a portal into `document.body` with the background
 * inert and hidden from assistive technology, first focus on Close, Tab contained, Escape closing and focus
 * returning to the trigger — the same contract as the flag archive dialog.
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
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const trigger = triggerRef.current;
    const background = [...document.body.children].filter(
      (child): child is HTMLElement => child !== dialog && child instanceof HTMLElement,
    );
    const restore = background.map((element) => ({
      element,
      inert: element.hasAttribute("inert"),
      ariaHidden: element.getAttribute("aria-hidden"),
    }));
    for (const { element } of restore) {
      element.setAttribute("inert", "");
      element.setAttribute("aria-hidden", "true");
    }
    closeRef.current?.focus();
    return () => {
      for (const { element, inert, ariaHidden } of restore) {
        if (inert) element.setAttribute("inert", "");
        else element.removeAttribute("inert");
        if (ariaHidden === null) element.removeAttribute("aria-hidden");
        else element.setAttribute("aria-hidden", ariaHidden);
      }
      if (trigger?.isConnected) trigger.focus();
    };
  }, [triggerRef]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>("button, summary")].filter(
      (control) => !control.hasAttribute("disabled"),
    );
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    } else if (!dialog.contains(document.activeElement)) {
      event.preventDefault();
      first.focus();
    }
  };

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg border border-border bg-background text-sm text-foreground shadow-lg">
        <div className="flex items-start justify-between gap-2 border-b p-4">
          <div className="space-y-1">
            <h2 id={titleId} className="text-base font-semibold">
              {labels.privacyTitle}
            </h2>
            <p className="text-xs text-muted-foreground">{labels.privacyDescription}</p>
          </div>
          <Button ref={closeRef} type="button" size="sm" variant="outline" onClick={onClose}>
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
      </div>
    </div>,
    document.body,
  );
}
