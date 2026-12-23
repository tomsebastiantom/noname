import type { RegisteredAgentDto } from "@noname/contracts";

export type ResolvedUserIdentity = NonNullable<RegisteredAgentDto["owner"]>;

/**
 * One rendering rule for a user id wherever an admin surface names a person: the human name first, the email second,
 * and the raw id only as the fallback or tooltip. A failed lookup renders the id instead of breaking the row.
 */
export function UserIdentity({
  userId,
  owner,
  unknownUserLabel,
  copyUserIdLabel,
}: {
  userId: string;
  owner?: ResolvedUserIdentity | null;
  unknownUserLabel: string;
  copyUserIdLabel: string;
}) {
  const displayName = owner?.displayName?.trim() || null;
  const email = owner?.email?.trim() || null;
  const primary = displayName ?? email;
  const copyButton = (
    <button
      type="button"
      className="mt-0.5 shrink-0 rounded p-0.5 text-xs text-muted-foreground hover:text-foreground"
      aria-label={copyUserIdLabel}
      title={copyUserIdLabel}
      onClick={() => {
        void navigator.clipboard?.writeText(userId).catch(() => {});
      }}
    >
      ⧉
    </button>
  );

  if (!primary) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1">
        <span className="font-mono text-xs" title={userId}>
          {unknownUserLabel}
        </span>
        {copyButton}
      </span>
    );
  }

  return (
    <span className="flex min-w-0 items-start gap-1">
      <span className="flex min-w-0 flex-col" title={userId}>
        <span className="truncate">{primary}</span>
        {displayName && email ? (
          <span className="truncate text-xs text-muted-foreground">{email}</span>
        ) : null}
      </span>
      {copyButton}
    </span>
  );
}
