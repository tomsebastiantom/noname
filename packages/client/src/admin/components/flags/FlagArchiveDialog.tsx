import { type KeyboardEvent, useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../../components/ui/button";
import { fillLabelTemplate } from "../../../lib/label-template";
import type { FeatureFlagsAdminLabels } from "./flags-labels";

type FlagArchiveDialogLabels = Pick<
  FeatureFlagsAdminLabels,
  "archiveConfirmTemplate" | "cancelLabel" | "confirmArchiveLabel"
>;

/**
 * Destructive archive confirmation.
 *
 * Rendered through a portal into `document.body`, with the rest of the body made inert and hidden
 * from assistive technology while open. Focus moves to Cancel (the least destructive action), Tab
 * stays in the dialog, Escape cancels, and focus returns to the Archive trigger on close.
 */
export function FlagArchiveDialog({
  labels,
  flagKey,
  onConfirm,
  onCancel,
  triggerRef,
}: Readonly<{
  labels: FlagArchiveDialogLabels;
  flagKey: string;
  onConfirm: () => void;
  onCancel: () => void;
  triggerRef: { current: HTMLButtonElement | null };
}>) {
  const labelId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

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
    cancelRef.current?.focus();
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
      onCancel();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>("button")].filter(
      (button) => !button.hasAttribute("disabled"),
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
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={labelId}
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-md space-y-3 rounded border border-border bg-background p-4 text-sm text-foreground shadow-lg">
        <p id={labelId}>{fillLabelTemplate(labels.archiveConfirmTemplate, { key: flagKey })}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button ref={cancelRef} type="button" variant="outline" onClick={onCancel}>
            {labels.cancelLabel}
          </Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>
            {labels.confirmArchiveLabel}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
