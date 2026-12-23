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
}: {
  userId: string;
  owner?: ResolvedUserIdentity | null;
  unknownUserLabel: string;
}) {
  const displayName = owner?.displayName?.trim() || null;
  const email = owner?.email?.trim() || null;
  const primary = displayName ?? email;

  if (!primary) {
    return (
      <span className="font-mono text-xs" title={userId}>
        {unknownUserLabel}
      </span>
    );
  }

  return (
    <span className="flex min-w-0 flex-col" title={userId}>
      <span className="truncate">{primary}</span>
      {displayName && email ? (
        <span className="truncate text-xs text-muted-foreground">{email}</span>
      ) : null}
    </span>
  );
}
