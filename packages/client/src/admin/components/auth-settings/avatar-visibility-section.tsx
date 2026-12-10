import type { AvatarVisibility } from "../../../auth/auth-settings";

/**
 * Tenant avatar exposure (L60, RFC D11–D13).
 *
 * A radio pair, not a switch: both policies are real and the visible one is always named. The warning is rendered **only**
 * while `public` is selected — it is the consequence of the current choice, not a permanent banner — and it says what an
 * operator actually needs to know: anyone can fetch the image, and caches may keep serving it for up to five minutes after
 * they switch back.
 *
 * The control is admin-only because the page is: `AuthSettingsForm` is guarded by `auth:manage`, and the server re-checks
 * that on the write. A change is audited server-side.
 */
export function AvatarVisibilitySection({
  avatarVisibility,
  legend,
  teamLabel,
  publicLabel,
  teamHint,
  publicWarning,
  onChange,
}: Readonly<{
  avatarVisibility: AvatarVisibility;
  legend: string;
  teamLabel: string;
  publicLabel: string;
  teamHint: string;
  publicWarning: string;
  onChange: (value: AvatarVisibility) => void;
}>) {
  return (
    <fieldset className="flex flex-col gap-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">{legend}</legend>
      <label className="flex cursor-pointer items-start gap-2">
        <input
          type="radio"
          name="avatar-visibility"
          value="team"
          checked={avatarVisibility === "team"}
          onChange={() => onChange("team")}
          className="mt-0.5 size-4"
        />
        <span className="flex flex-col gap-1">
          <span className="text-sm">{teamLabel}</span>
          <span className="text-xs text-muted-foreground">{teamHint}</span>
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-2">
        <input
          type="radio"
          name="avatar-visibility"
          value="public"
          checked={avatarVisibility === "public"}
          onChange={() => onChange("public")}
          className="mt-0.5 size-4"
        />
        <span className="text-sm">{publicLabel}</span>
      </label>
      {avatarVisibility === "public" ? (
        <p role="status" data-avatar-public-warning className="text-xs text-destructive">
          {publicWarning}
        </p>
      ) : null}
    </fieldset>
  );
}
