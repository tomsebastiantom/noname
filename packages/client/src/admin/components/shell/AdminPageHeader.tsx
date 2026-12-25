export function AdminPageHeader({
  title,
  description,
}: {
  title: string;
  description?: string | null;
}) {
  return (
    <header className="border-b px-4 py-4 sm:px-6 lg:px-8 lg:py-5">
      <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h2>
      {description ? (
        <p className="mt-1 max-w-prose text-sm text-muted-foreground">{description}</p>
      ) : null}
    </header>
  );
}
