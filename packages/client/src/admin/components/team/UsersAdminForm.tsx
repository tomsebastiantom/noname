import { useActions, useStateValue } from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import { useMemo, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { assignableStaffRoles, type TeamUser } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Card, CardContent } from "../../../components/ui/card";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { DataTable, type DataTableColumn } from "../shared/DataTable";
import { PagerButtons } from "../shared/PagerButtons";
import { useRowDrawer } from "../shared/use-row-drawer";
import { InviteMemberDrawer } from "./InviteMemberDrawer";
import { humanizeUserState, TeamMemberDrawer } from "./TeamMemberDrawer";

type UsersAdminProps = AdminComponentProps<"UsersAdminForm">;

/**
 * Team members (ADMIN-ACCESS §5.5; L59).
 *
 * The page renders because the server projected it in — no second route gate, no forbidden-role page. Only the write
 * surface is an affordance (`useAdminRouteState("access")` + `AdminWriteScope`). A row opens the person's detail
 * drawer; the table itself is read-first, with a "You" badge on the current user. Inviting is an action drawer, not a
 * second card beside the roster.
 */
export function UsersAdminForm({ props }: ComponentCtx<UsersAdminProps>) {
  const labels = props;
  const access = useAdminRouteState("access");
  const { execute } = useActions();

  const users = (useStateValue(ADMIN_STATE.team.users) as TeamUser[] | undefined) ?? [];
  const loading = (useStateValue(ADMIN_STATE.team.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.team.error) as string | null | undefined;
  const inviteWarnings =
    (useStateValue(ADMIN_STATE.team.inviteWarnings) as string[] | undefined) ?? [];
  const nextCursor = useStateValue(ADMIN_STATE.team.nextCursor) as string | null | undefined;
  const pageCursors = useStateValue(ADMIN_STATE.team.pageCursors) as
    | Array<string | null>
    | undefined;
  const hasPreviousPage = (pageCursors?.length ?? 1) > 1;
  // Only a single, final page is the complete roster. The client's last-admin pre-check is
  // an affordance, so on a partial roster it stands aside and lets the authoritative server check.
  const rosterComplete = (nextCursor ?? null) === null && !hasPreviousPage;

  const roleOptions = useMemo(() => assignableStaffRoles(access.session), [access.session]);
  /** The open drawer's row id + the row element focus returns to (or this table region, if the row was removed). */
  const { selectedId, openRow, closeRow, fallbackRef } = useRowDrawer<HTMLDivElement>();
  /** An outcome that outlives the drawer (remove-from-store closes it). */
  const [panelNotice, setPanelNotice] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);

  const selectedUser = users.find((user) => user.userId === selectedId) ?? null;

  const columns: DataTableColumn<TeamUser>[] = [
    {
      key: "email",
      header: labels.emailColumnHeader,
      cell: (row) => (
        <div>
          <div className="flex items-center gap-2">
            <p className="font-medium">{row.email}</p>
            {access.session?.userId === row.userId ? (
              <Badge variant="outline">{labels.youBadgeLabel}</Badge>
            ) : null}
          </div>
          {row.displayName !== row.email ? (
            <p className="text-xs text-muted-foreground">{row.displayName}</p>
          ) : null}
        </div>
      ),
    },
    {
      key: "role",
      header: labels.roleColumnHeader,
      cell: (row) => <Badge variant="outline">{row.role}</Badge>,
    },
    {
      key: "mfa",
      header: labels.mfaColumnHeader,
      cell: (row) => (
        <Badge variant={row.mfaEnrolled === true ? "default" : "outline"}>
          {row.mfaEnrolled === true
            ? labels.mfaEnabledLabel
            : row.mfaEnrolled === false
              ? labels.mfaOffLabel
              : labels.mfaUnknownLabel}
        </Badge>
      ),
    },
    {
      key: "state",
      header: labels.statusColumnHeader,
      cell: (row) => (
        <span className="text-sm text-muted-foreground">{humanizeUserState(row.state)}</span>
      ),
    },
  ];

  const displayError = loadError ?? null;

  if (loading) {
    return <p className="text-muted-foreground">{labels.loadingLabel}</p>;
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-6">
      <AdminWriteScope state={access.state} onRetry={access.retry}>
        <div className="flex flex-col gap-6">
          <Card ref={fallbackRef} tabIndex={-1}>
            <CardContent className="pt-6">
              <div className="mb-4 flex justify-end">
                <Button
                  type="button"
                  onClick={() => {
                    setPanelNotice(null);
                    setInviteOpen(true);
                  }}
                >
                  {labels.inviteButtonLabel}
                </Button>
              </div>
              <DataTable
                columns={columns}
                rows={users}
                rowKey={(row) => row.userId}
                emptyMessage={labels.emptyTableMessage}
                rowLabel={(row) => `${labels.manageRowLabel} ${row.email}`}
                rowOpens="dialog"
                onRowClick={(row, opener) => {
                  setPanelNotice(null);
                  openRow(row.userId, opener);
                }}
              />
              <div className="mt-4">
                <PagerButtons
                  previousLabel={labels.previousLabel}
                  nextLabel={labels.nextLabel}
                  previousDisabled={loading || !hasPreviousPage}
                  nextDisabled={loading || !nextCursor}
                  onPrevious={() =>
                    void execute({
                      action: "changeTeamUsersPage",
                      params: { direction: "previous" },
                    })
                  }
                  onNext={() =>
                    void execute({ action: "changeTeamUsersPage", params: { direction: "next" } })
                  }
                />
              </div>
            </CardContent>
          </Card>
        </div>
      </AdminWriteScope>

      {displayError ? (
        <Alert variant="destructive">
          <AlertDescription>{displayError}</AlertDescription>
        </Alert>
      ) : null}
      {panelNotice ? (
        <Alert>
          <AlertDescription>{panelNotice}</AlertDescription>
        </Alert>
      ) : null}
      {inviteWarnings.length > 0 ? (
        <Alert>
          <AlertDescription>{inviteWarnings.join(" ")}</AlertDescription>
        </Alert>
      ) : null}

      {inviteOpen ? (
        <InviteMemberDrawer
          props={labels}
          roleOptions={roleOptions}
          writeState={access.state}
          onRetry={access.retry}
          onClose={() => setInviteOpen(false)}
          onInvited={(message) => {
            setPanelNotice(message);
            setInviteOpen(false);
          }}
        />
      ) : null}

      {selectedUser ? (
        <TeamMemberDrawer
          props={props}
          emit={() => {}}
          user={selectedUser}
          users={rosterComplete ? users : null}
          session={access.session}
          writeState={access.state}
          onRetry={access.retry}
          onClose={closeRow}
          onActionSuccess={(message) => {
            // The refreshed roster no longer contains a removed member, so the drawer would unmount and lose its own
            // success state; the page keeps the outcome instead.
            setPanelNotice(message);
            closeRow();
          }}
          roleOptions={roleOptions}
        />
      ) : null}
    </div>
  );
}
