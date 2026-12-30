import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

const FOCUSABLE_SELECTOR =
  'button, summary, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * The admin's one modal shell: portal into `document.body`, every other body child inert and hidden from
 * assistive technology while open, focus on the first control, Tab contained inside the panel, Escape closing,
 * and focus returned to the trigger on close. The flag archive, route archive and replay privacy dialogs all
 * render through this shell instead of each carrying a copy of the focus/inert handling.
 */
export function AdminModalDialog({
  role = "dialog",
  labelledBy,
  panelClassName = "w-full max-w-md space-y-3 rounded border border-border bg-background p-4 text-sm text-foreground shadow-lg",
  onClose,
  triggerRef,
  children,
}: {
  role?: "dialog" | "alertdialog";
  labelledBy?: string;
  panelClassName?: string;
  onClose: () => void;
  triggerRef: { current: HTMLButtonElement | null };
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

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
    dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)?.focus();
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
      onCloseRef.current();
      return;
    }
    if (event.key !== "Tab") return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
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
      role={role}
      aria-modal="true"
      aria-labelledby={labelledBy}
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className={panelClassName}>{children}</div>
    </div>,
    document.body,
  );
}
