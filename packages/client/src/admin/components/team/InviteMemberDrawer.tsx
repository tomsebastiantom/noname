import type { AdminComponentProps } from "@noname/catalog";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AdminAccessState } from "../../../auth/admin-access";
import type { StaffRole } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";

type UsersAdminLabels = AdminComponentProps<"UsersAdminForm">;

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Inviting a person is an action, not a permanent half-width card beside the roster. The drawer follows the same
 * dialog contract as the member detail: labelled, modal, Escape closes, focus lands on the first field and returns
 * to the opener. The server still owns the actual invite and the role cap.
 */
export function InviteMemberDrawer({
  props: labels,
  roleOptions,
  writeState,
  onRetry,
  onClose,
  onInvited,
}: Readonly<{
  props: UsersAdminLabels;
  roleOptions: readonly StaffRole[];
  writeState: AdminAccessState;
  onRetry: () => void;
  onClose: () => void;
  onInvited: (message: string) => void;
}>) {
  const catalog = useCatalogSubmit();
  const { pending, error } = catalog;
  const panelRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [email, setEmail] = useState("");
  const [givenName, setGivenName] = useState("");
  const [familyName, setFamilyName] = useState("");
  const [role, setRole] = useState<StaffRole>("editor");

  const defaultRole = useMemo(() => roleOptions[0] ?? "editor", [roleOptions]);

  useEffect(() => {
    if (roleOptions.length > 0 && !roleOptions.includes(role)) setRole(defaultRole);
  }, [role, roleOptions, defaultRole]);

  useEffect(() => {
    const panel = panelRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      panel
        ? [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
            (element) => !element.hasAttribute("disabled"),
          )
        : [];
    emailRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panel) return;
      const elements = focusable();
      if (elements.length === 0) return;
      const first = elements[0] as HTMLElement;
      const last = elements[elements.length - 1] as HTMLElement;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus?.();
    };
  }, []);

  async function handleInvite() {
    await catalog.submit({
      action: "inviteTeamUser",
      params: {
        email: email.trim(),
        givenName: givenName.trim() || undefined,
        familyName: familyName.trim() || undefined,
        role,
      },
      successMessage: labels.inviteSuccessMessage,
      onSuccess: () => onInvited(labels.inviteSuccessMessage),
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={labels.inviteSectionTitle}
        tabIndex={-1}
        className="h-full w-full max-w-md overflow-y-auto bg-background p-6 shadow-xl outline-none"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">{labels.inviteSectionTitle}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{labels.inviteSectionDescription}</p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {labels.closeLabel}
          </Button>
        </div>

        <AdminWriteScope state={writeState} onRetry={onRetry}>
          <form
            className="mt-6 flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void handleInvite();
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="invite-email">{labels.inviteEmailLabel}</Label>
              <Input
                ref={emailRef}
                id="invite-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                autoComplete="off"
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-given">{labels.inviteGivenNameLabel}</Label>
                <Input
                  id="invite-given"
                  value={givenName}
                  onChange={(event) => setGivenName(event.target.value)}
                  autoComplete="off"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="invite-family">{labels.inviteFamilyNameLabel}</Label>
                <Input
                  id="invite-family"
                  value={familyName}
                  onChange={(event) => setFamilyName(event.target.value)}
                  autoComplete="off"
                />
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="invite-role">{labels.inviteRoleLabel}</Label>
              <select
                id="invite-role"
                className="rounded-md border border-input bg-background px-3 py-2 text-sm"
                value={role}
                onChange={(event) => setRole(event.target.value as StaffRole)}
              >
                {roleOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <Button type="submit" disabled={pending}>
              {pending ? labels.invitingLabel : labels.inviteLabel}
            </Button>
          </form>
        </AdminWriteScope>
      </div>
    </div>
  );
}
