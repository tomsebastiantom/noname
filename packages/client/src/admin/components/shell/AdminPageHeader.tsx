export function AdminPageHeader({
  title,
  description,
  actionsRef,
}: {
  title: string;
  description?: string | null;
  actionsRef?: (node: HTMLDivElement | null) => void;
}) {
  return (
    <header className="border-b px-4 py-4 sm:px-6 lg:px-8 lg:py-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
          {description ? (
            <p className="mt-1 max-w-prose text-sm text-muted-foreground">{description}</p>
          ) : null}
        </div>
        <div
          ref={actionsRef}
          data-admin-page-actions
          className="flex flex-wrap items-center justify-end gap-2"
        />
      </div>
    </header>
  );
}
