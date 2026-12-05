import type { RenderCaptureSettingsDto } from "@noname/contracts";
import type { ComponentCtx } from "../types";
import { partialNoticeText } from "./capture-model";

/**
 * `PartialCaptureNotice` — the one sentence the RFC requires when partial capture is on (RFC-FORM-003 §5.2 rule 1).
 *
 * The setting's description states plainly that partial answers are stored before submit, and the form renders a
 * notice when it is on. A visitor who cannot see that their half-finished answers are kept has not consented to it,
 * so this block is rendered by `FormBlock` whenever `capture.partial.enabled` is true — and `partialNoticeText`
 * supplies a default sentence when the operator did not write one, because "no notice configured" must not mean
 * "capture silently".
 */

export type PartialCaptureNoticeProps = {
  capture: RenderCaptureSettingsDto;
  locale?: string | null;
  /** Set once the browser has saved this session's partial, so the visitor sees that it worked. */
  savedAt?: string | null;
};

export function PartialCaptureNotice({ props }: ComponentCtx<PartialCaptureNoticeProps>) {
  const text = partialNoticeText(props.capture);
  if (text === null) return null;
  return (
    <p className="text-xs text-muted-foreground" role="note">
      {text}
      {props.savedAt ? <span> · Saved {new Date(props.savedAt).toLocaleTimeString()}</span> : null}
    </p>
  );
}
