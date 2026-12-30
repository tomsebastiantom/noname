import { useId } from "react";
import { Button } from "../../../components/ui/button";
import { fillLabelTemplate } from "../../../lib/label-template";
import { AdminModalDialog } from "../shared/AdminModalDialog";
import type { FeatureFlagsAdminLabels } from "./flags-labels";

type FlagArchiveDialogLabels = Pick<
  FeatureFlagsAdminLabels,
  "archiveConfirmTemplate" | "cancelLabel" | "confirmArchiveLabel"
>;

/**
 * Destructive archive confirmation. The shared admin modal shell makes the rest of the page inert,
 * focuses Cancel (the first control, the least destructive action), contains Tab, closes on Escape
 * and returns focus to the Archive trigger.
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
  return (
    <AdminModalDialog
      role="alertdialog"
      labelledBy={labelId}
      onClose={onCancel}
      triggerRef={triggerRef}
    >
      <p id={labelId}>{fillLabelTemplate(labels.archiveConfirmTemplate, { key: flagKey })}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          {labels.cancelLabel}
        </Button>
        <Button type="button" variant="destructive" onClick={onConfirm}>
          {labels.confirmArchiveLabel}
        </Button>
      </div>
    </AdminModalDialog>
  );
}
