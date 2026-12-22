import { useMemo, useState } from "react";
import {
  type DocumentEditor,
  fetchDocumentEditors,
  fetchDocumentPublishers,
} from "../../../auth/document-scope";
import { fetchTeamUsers, type TeamUser } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Label } from "../../../components/ui/label";
import { useCursorPager } from "../../../components/use-cursor-pager";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import { PagerButtons } from "./PagerButtons";

export type DocumentShareFieldLabels = {
  shareTitle: string;
  shareHint: string;
  shareUserLabel: string;
  shareGrantLabel: string;
  shareGrantingLabel: string;
  shareRevokeLabel: string;
  shareRevokingLabel: string;
  shareGrantSuccessMessage: string;
  shareRevokeSuccessMessage: string;
  shareEmptyMessage: string;
  shareLoadingLabel: string;
  shareSelectPlaceholder: string;
  sharePreviousLabel: string;
  shareNextLabel: string;
};

export type DocumentPublisherShareFieldLabels = {
  publisherShareTitle: string;
  publisherShareHint: string;
  publisherShareUserLabel: string;
  publisherShareGrantLabel: string;
  publisherShareGrantingLabel: string;
  publisherShareRevokeLabel: string;
  publisherShareRevokingLabel: string;
  publisherShareGrantSuccessMessage: string;
  publisherShareRevokeSuccessMessage: string;
  publisherShareEmptyMessage: string;
  publisherShareLoadingLabel: string;
  publisherShareSelectPlaceholder: string;
  sharePreviousLabel: string;
  shareNextLabel: string;
};

export type DocumentShareSlotLabels = DocumentShareFieldLabels & DocumentPublisherShareFieldLabels;

export type DocumentShareSlot = "editor" | "publisher";

type ResolvedShareLabels = DocumentShareFieldLabels;

function resolveShareLabels(
  labels: DocumentShareSlotLabels,
  slot: DocumentShareSlot,
): ResolvedShareLabels {
  if (slot === "editor") {
    return {
      shareTitle: labels.shareTitle,
      shareHint: labels.shareHint,
      shareUserLabel: labels.shareUserLabel,
      shareGrantLabel: labels.shareGrantLabel,
      shareGrantingLabel: labels.shareGrantingLabel,
      shareRevokeLabel: labels.shareRevokeLabel,
      shareRevokingLabel: labels.shareRevokingLabel,
      shareGrantSuccessMessage: labels.shareGrantSuccessMessage,
      shareRevokeSuccessMessage: labels.shareRevokeSuccessMessage,
      shareEmptyMessage: labels.shareEmptyMessage,
      shareLoadingLabel: labels.shareLoadingLabel,
      shareSelectPlaceholder: labels.shareSelectPlaceholder,
      sharePreviousLabel: labels.sharePreviousLabel,
      shareNextLabel: labels.shareNextLabel,
    };
  }
  return {
    shareTitle: labels.publisherShareTitle,
    shareHint: labels.publisherShareHint,
    shareUserLabel: labels.publisherShareUserLabel,
    shareGrantLabel: labels.publisherShareGrantLabel,
    shareGrantingLabel: labels.publisherShareGrantingLabel,
    shareRevokeLabel: labels.publisherShareRevokeLabel,
    shareRevokingLabel: labels.publisherShareRevokingLabel,
    shareGrantSuccessMessage: labels.publisherShareGrantSuccessMessage,
    shareRevokeSuccessMessage: labels.publisherShareRevokeSuccessMessage,
    shareEmptyMessage: labels.publisherShareEmptyMessage,
    shareLoadingLabel: labels.publisherShareLoadingLabel,
    shareSelectPlaceholder: labels.publisherShareSelectPlaceholder,
    sharePreviousLabel: labels.sharePreviousLabel,
    shareNextLabel: labels.shareNextLabel,
  };
}

function grantableUsers(
  users: readonly TeamUser[],
  sharedIds: Set<string>,
  slot: DocumentShareSlot,
): TeamUser[] {
  return users.filter((user) => {
    if (sharedIds.has(user.userId)) return false;
    if (slot === "publisher") {
      return user.role === "publisher" || user.role === "admin";
    }
    return true;
  });
}

function errorMessage(error: unknown): string | null {
  if (!error) return null;
  return error instanceof Error ? error.message : String(error);
}

const ALL_USERS_QUERY: Record<string, never> = {};

export function DocumentShareField({
  documentId,
  labels,
  slot,
}: {
  documentId: string;
  labels: DocumentShareSlotLabels;
  slot: DocumentShareSlot;
}) {
  const resolved = resolveShareLabels(labels, slot);
  const fieldId = `${slot}-share-user-${documentId}`;
  const { run, executeAction, error, success, reset } = useCatalogSubmit();
  const membersQuery = useMemo(() => ({ documentId, slot }), [documentId, slot]);
  const membersPager = useCursorPager<
    DocumentEditor,
    { documentId: string; slot: DocumentShareSlot }
  >({
    query: membersQuery,
    fetchPage: async ({ query, cursor, limit, signal }) => {
      const options = {
        ...(limit !== undefined ? { limit } : {}),
        cursor,
        signal,
      };
      return query.slot === "editor"
        ? fetchDocumentEditors(query.documentId, options)
        : fetchDocumentPublishers(query.documentId, options);
    },
  });
  const usersPager = useCursorPager<TeamUser, Record<string, never>>({
    query: ALL_USERS_QUERY,
    fetchPage: async ({ cursor, limit, signal }) =>
      fetchTeamUsers({
        ...(limit !== undefined ? { limit } : {}),
        cursor,
        signal,
      }),
  });
  const loading = membersPager.state.loading || usersPager.state.loading;
  const loadError = errorMessage(membersPager.state.error) ?? errorMessage(usersPager.state.error);
  const members = membersPager.state.items;
  const users = usersPager.state.items;
  const [userId, setUserId] = useState("");
  const [granting, setGranting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  function userLabel(id: string): string {
    const user = users.find((u) => u.userId === id);
    return user ? `${user.displayName} (${user.email})` : id;
  }

  async function reloadPages(): Promise<void> {
    await Promise.all([membersPager.pager.reload(), usersPager.pager.reload()]);
  }

  async function handleGrant() {
    if (!userId) return;
    reset();
    await run(
      async () => {
        await executeAction("grantDocumentShare", { documentId, slot, userId });
        setUserId("");
      },
      {
        successMessage: resolved.shareGrantSuccessMessage,
        onPendingChange: setGranting,
        onSuccess: () => void reloadPages(),
      },
    );
  }

  async function handleRevoke(memberUserId: string) {
    reset();
    await run(
      async () => {
        await executeAction("revokeDocumentShare", { documentId, slot, userId: memberUserId });
      },
      {
        successMessage: resolved.shareRevokeSuccessMessage,
        onPendingChange: (pending) => setRevokingId(pending ? memberUserId : null),
        onSuccess: () => void reloadPages(),
      },
    );
  }

  const displayError = error ?? loadError;

  if (loading) {
    return <p className="text-sm text-muted-foreground">{resolved.shareLoadingLabel}</p>;
  }

  const sharedIds = new Set(members.map((member) => member.id));
  const selectableUsers = grantableUsers(users, sharedIds, slot);

  return (
    <div className="flex flex-col gap-3 rounded-md border border-border p-4">
      <div>
        <p className="text-sm font-medium text-foreground">{resolved.shareTitle}</p>
        <p className="text-xs text-muted-foreground">{resolved.shareHint}</p>
      </div>

      {members.length === 0 ? (
        <p className="text-sm text-muted-foreground">{resolved.shareEmptyMessage}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {members.map((member) => (
            <li
              key={member.id}
              className="flex flex-wrap items-center justify-between gap-2 text-sm"
            >
              <span>{userLabel(member.id)}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={granting || revokingId !== null}
                onClick={() => void handleRevoke(member.id)}
              >
                {revokingId === member.id ? resolved.shareRevokingLabel : resolved.shareRevokeLabel}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {membersPager.state.previousCursors.length > 0 || membersPager.state.nextCursor !== null ? (
        <PagerButtons
          previousLabel={resolved.sharePreviousLabel}
          nextLabel={resolved.shareNextLabel}
          previousDisabled={
            membersPager.state.loading || membersPager.state.previousCursors.length === 0
          }
          nextDisabled={membersPager.state.loading || membersPager.state.nextCursor === null}
          onPrevious={() => void membersPager.pager.previous()}
          onNext={() => void membersPager.pager.next()}
        />
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fieldId}>{resolved.shareUserLabel}</Label>
        <select
          id={fieldId}
          className="rounded-md border border-input bg-background px-3 py-2 text-sm"
          value={userId}
          onChange={(e) => setUserId(e.target.value)}
        >
          <option value="">{resolved.shareSelectPlaceholder}</option>
          {selectableUsers.map((user) => (
            <option key={user.userId} value={user.userId}>
              {user.displayName} ({user.email})
            </option>
          ))}
        </select>
      </div>

      {usersPager.state.previousCursors.length > 0 || usersPager.state.nextCursor !== null ? (
        <PagerButtons
          previousLabel={resolved.sharePreviousLabel}
          nextLabel={resolved.shareNextLabel}
          previousDisabled={
            usersPager.state.loading || usersPager.state.previousCursors.length === 0
          }
          nextDisabled={usersPager.state.loading || usersPager.state.nextCursor === null}
          onPrevious={() => void usersPager.pager.previous()}
          onNext={() => void usersPager.pager.next()}
        />
      ) : null}

      <Button
        type="button"
        variant="secondary"
        disabled={!userId || granting || revokingId !== null}
        onClick={() => void handleGrant()}
      >
        {granting ? resolved.shareGrantingLabel : resolved.shareGrantLabel}
      </Button>

      {displayError ? (
        <Alert variant="destructive">
          <AlertDescription>{displayError}</AlertDescription>
        </Alert>
      ) : null}

      {success ? (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}
