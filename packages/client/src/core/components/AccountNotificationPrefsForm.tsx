import { useStateValue } from "@json-render/react";
import { AGENT_REVIEW_REQUESTED_TRIGGER } from "@noname/contracts";
import { useEffect, useState } from "react";
import type { NotificationPreferences } from "../../auth/notifications-settings";
import { hasSessionHint } from "../../auth/session";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { Label } from "../../components/ui/label";
import {
  ACCOUNT_NOTIFICATION_PREFS_STATE,
  type AccountNotificationPrefsState,
} from "../login-state";
import { mergeCatalogError, useCatalogSubmit } from "../use-catalog-submit";
import { useMountAction } from "./MountAction";
import type { ComponentCtx } from "./types";

/**
 * The zone list comes from the runtime, not a baked-in table: it is the same list the server
 * validates against, so the UI cannot offer a value the API rejects.
 */
const TIME_ZONES: string[] = (() => {
  const supported = (
    Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
  ).supportedValuesOf?.("timeZone");
  if (supported && supported.length > 0) return supported;
  const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return resolved ? [resolved] : ["UTC"];
})();

function timezoneOptions(current: string): string[] {
  if (current && !TIME_ZONES.includes(current)) return [current, ...TIME_ZONES];
  return TIME_ZONES;
}

type AccountNotificationPrefsLabels = {
  inboxHref: string | null;
  title: string;
  description: string | null;
  signInRequiredDescription: string;
  signInLinkLabel: string;
  loadingLabel: string;
  saveLabel: string;
  savingLabel: string;
  successMessage: string;
  inboxLinkLabel: string;
  channelsSectionTitle: string;
  categoriesSectionTitle: string;
  triggersSectionTitle: string;
  timezoneSectionTitle: string;
  timezoneLabel: string;
  timezoneHelper: string;
  transactionalNote: string;
  channelEmailLabel: string;
  channelEmailHelper: string;
  channelSmsLabel: string;
  channelSmsHelper: string;
  channelPushLabel: string;
  channelPushHelper: string;
  channelInAppLabel: string;
  channelInAppHelper: string;
  categoryMarketingLabel: string;
  categoryMarketingHelper: string;
  categoryOperationalLabel: string;
  categoryOperationalHelper: string;
  triggerAgentReviewRequestedLabel: string;
  triggerAgentReviewRequestedHelper: string;
};

function PrefToggle({
  id,
  checked,
  onChange,
  label,
  helper,
}: Readonly<{
  id: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  helper: string;
}>) {
  return (
    <div className="flex items-start gap-3 rounded-md border p-3">
      <input
        id={id}
        type="checkbox"
        className="mt-1 h-4 w-4"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <div className="space-y-1">
        <Label htmlFor={id}>{label}</Label>
        <p className="text-sm text-muted-foreground">{helper}</p>
      </div>
    </div>
  );
}

function applyLoadedPrefs(loaded: NotificationPreferences) {
  return {
    channels: { ...loaded.channels },
    categories: { ...loaded.categories },
    triggers: { ...(loaded.triggers ?? {}) },
  };
}

export function AccountNotificationPrefsForm({
  props,
}: ComponentCtx<AccountNotificationPrefsLabels>) {
  const labels = props;
  const loggedIn = hasSessionHint();
  const { submit, pending, error, success, clearSuccess } = useCatalogSubmit();

  useMountAction("loadNotificationPreferences");

  const loaded = useStateValue(ACCOUNT_NOTIFICATION_PREFS_STATE.loaded) as
    AccountNotificationPrefsState | null | undefined;
  const loading =
    (useStateValue(ACCOUNT_NOTIFICATION_PREFS_STATE.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ACCOUNT_NOTIFICATION_PREFS_STATE.error) as
    string | null | undefined;

  const [channels, setChannels] = useState<NotificationPreferences["channels"]>({
    email: true,
    sms: false,
    push: true,
    in_app: true,
  });
  const [categories, setCategories] = useState<NotificationPreferences["categories"]>({
    marketing: false,
    operational: true,
  });
  const [triggers, setTriggers] = useState<NonNullable<NotificationPreferences["triggers"]>>({});
  const [timezone, setTimezone] = useState<string>("");

  useEffect(() => {
    if (!loaded) return;
    const next = applyLoadedPrefs(loaded);
    setChannels(next.channels);
    setCategories(next.categories);
    setTriggers(next.triggers);
    // Default to the browser's zone when the contact has none: better than an empty select.
    setTimezone(loaded.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "");
  }, [loaded]);

  if (!loggedIn) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{labels.title}</CardTitle>
          {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-muted-foreground">{labels.signInRequiredDescription}</p>
          <a href="/login" className="text-sm font-medium underline-offset-4 hover:underline">
            {labels.signInLinkLabel}
          </a>
        </CardContent>
      </Card>
    );
  }

  const displayError = mergeCatalogError(error, loadError);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {displayError ? (
          <Alert variant="destructive">
            <AlertDescription>{displayError}</AlertDescription>
          </Alert>
        ) : null}
        {success ? (
          <Alert>
            <AlertDescription>{labels.successMessage}</AlertDescription>
          </Alert>
        ) : null}

        {loading && !loaded ? (
          <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
        ) : null}

        {loaded ? (
          <form
            className="space-y-6"
            onSubmit={(e) => {
              e.preventDefault();
              clearSuccess();
              void submit({
                action: "saveNotificationPreferences",
                params: { channels, categories, triggers, timezone: timezone || null },
              });
            }}
          >
            <div className="space-y-3">
              <h3 className="text-sm font-medium">{labels.channelsSectionTitle}</h3>
              <PrefToggle
                id="pref-channel-email"
                checked={channels.email}
                onChange={(email) => setChannels((prev) => ({ ...prev, email }))}
                label={labels.channelEmailLabel}
                helper={labels.channelEmailHelper}
              />
              <PrefToggle
                id="pref-channel-sms"
                checked={channels.sms}
                onChange={(sms) => setChannels((prev) => ({ ...prev, sms }))}
                label={labels.channelSmsLabel}
                helper={labels.channelSmsHelper}
              />
              <PrefToggle
                id="pref-channel-push"
                checked={channels.push}
                onChange={(push) => setChannels((prev) => ({ ...prev, push }))}
                label={labels.channelPushLabel}
                helper={labels.channelPushHelper}
              />
              <PrefToggle
                id="pref-channel-in-app"
                checked={channels.in_app}
                onChange={(in_app) => setChannels((prev) => ({ ...prev, in_app }))}
                label={labels.channelInAppLabel}
                helper={labels.channelInAppHelper}
              />
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-medium">{labels.timezoneSectionTitle}</h3>
              <div className="space-y-1">
                <Label htmlFor="pref-timezone">{labels.timezoneLabel}</Label>
                <select
                  id="pref-timezone"
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                >
                  {timezoneOptions(timezone).map((zone) => (
                    <option key={zone} value={zone}>
                      {zone}
                    </option>
                  ))}
                </select>
                <p className="text-sm text-muted-foreground">{labels.timezoneHelper}</p>
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-medium">{labels.categoriesSectionTitle}</h3>
              <p className="text-sm text-muted-foreground">{labels.transactionalNote}</p>
              <PrefToggle
                id="pref-category-marketing"
                checked={categories.marketing}
                onChange={(marketing) => setCategories((prev) => ({ ...prev, marketing }))}
                label={labels.categoryMarketingLabel}
                helper={labels.categoryMarketingHelper}
              />
              <PrefToggle
                id="pref-category-operational"
                checked={categories.operational}
                onChange={(operational) => setCategories((prev) => ({ ...prev, operational }))}
                label={labels.categoryOperationalLabel}
                helper={labels.categoryOperationalHelper}
              />
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-medium">{labels.triggersSectionTitle}</h3>
              <PrefToggle
                id="pref-trigger-agent-review-requested"
                checked={triggers[AGENT_REVIEW_REQUESTED_TRIGGER]?.enabled !== false}
                onChange={(enabled) =>
                  setTriggers((prev) => ({
                    ...prev,
                    [AGENT_REVIEW_REQUESTED_TRIGGER]: { enabled },
                  }))
                }
                label={labels.triggerAgentReviewRequestedLabel}
                helper={labels.triggerAgentReviewRequestedHelper}
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={pending}>
                {pending ? labels.savingLabel : labels.saveLabel}
              </Button>
              {labels.inboxHref ? (
                <a
                  href={labels.inboxHref}
                  className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  {labels.inboxLinkLabel}
                </a>
              ) : null}
            </div>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}
