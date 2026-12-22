import { Button } from "../../../components/ui/button";

/**
 * Page-local Previous/Next controls for a cursor-paged admin list. The caller owns the shared
 * `CursorPager` state; this component only exposes the two moves when the contract has a cursor.
 */
export function PagerButtons({
  previousLabel,
  nextLabel,
  previousDisabled,
  nextDisabled,
  onPrevious,
  onNext,
}: Readonly<{
  previousLabel: string;
  nextLabel: string;
  previousDisabled: boolean;
  nextDisabled: boolean;
  onPrevious: () => void;
  onNext: () => void;
}>) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={previousDisabled}
        onClick={onPrevious}
      >
        {previousLabel}
      </Button>
      <Button type="button" variant="outline" size="sm" disabled={nextDisabled} onClick={onNext}>
        {nextLabel}
      </Button>
    </div>
  );
}
