import { useActions, useStateValue } from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import type { CommsProviderName } from "@noname/contracts";
import {
  COMMS_EMAIL_PROVIDERS,
  COMMS_SMS_PROVIDERS,
  commsTestEmailInputSchema,
} from "@noname/contracts";
import { useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type { CommsTestEmailResult } from "../../../auth/integrations-settings";
import type { IntegrationsCommsLoaded } from "../../../core/actions/integrations";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import { AdminWriteScope } from "../shared/AdminWriteScope";

type IntegrationsCommsLabels = AdminComponentProps<"IntegrationsCommsForm">;

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function testResultMessage(labels: IntegrationsCommsLabels, result: CommsTestEmailResult): string {
  if (result.status === "sent") return labels.testEmailSentMessage;
  if (result.status === "queued") return labels.testEmailQueuedMessage;
  if (result.status === "unconfirmed") {
    if (result.reason === "verification_not_saved") {
      return labels.testEmailUnconfirmedVerificationMessage;
    }
    if (result.reason === "provider_no_response") {
      return labels.testEmailProviderNoResponseMessage;
    }
    return labels.testEmailUnconfirmedMessage;
  }
  switch (result.reason) {
    case "no_credentials":
      return labels.testEmailFailedNoCredentialsMessage;
    case "credentials_unavailable":
      return labels.testEmailFailedCredentialsUnavailableMessage;
    case "sms_provider":
      return fillTemplate(labels.testEmailFailedSmsProviderTemplate, {
        provider: result.provider ?? "",
      });
    case "missing_from_address":
      return labels.testEmailFailedMissingFromMessage;
    case "test_sender_unavailable":
      return labels.testEmailFailedSenderUnavailableMessage;
    case "sender_validation":
      return labels.testEmailFailedSenderValidationMessage;
    case "sender_secret_missing":
      return labels.testEmailFailedSenderSecretMessage;
    case "provider_unavailable":
      return labels.testEmailFailedProviderUnavailableMessage;
    case "request_rejected":
      return labels.testEmailRequestRejectedMessage;
    case "provider_rejected":
      return labels.testEmailFailedFallbackMessage;
    case "recipient_required":
      return labels.testEmailRecipientRequiredLabel;
    default:
      return fillTemplate(labels.testEmailFailedTemplate, {
        error: result.error ?? labels.testEmailFailedFallbackMessage,
      });
  }
}

function IntegrationsCommsFields({
  loaded,
  labels,
  loadError,
}: {
  loaded: IntegrationsCommsLoaded;
  labels: IntegrationsCommsLabels;
  loadError: string | null | undefined;
}) {
  const catalog = useCatalogSubmit();
  const { submit, pending, error, success, clearSuccess } = catalog;
  const { execute } = useActions();

  const [emailProvider, setEmailProvider] = useState<CommsProviderName>(loaded.emailProvider);
  const [apiKey, setApiKey] = useState("");
  const [fromEmail, setFromEmail] = useState(loaded.fromEmail ?? "");
  const [fromName, setFromName] = useState(loaded.fromName ?? "");
  const [mailgunDomain, setMailgunDomain] = useState(loaded.mailgunDomain ?? "");
  const [testRecipient, setTestRecipient] = useState("");
  const [testRecipientError, setTestRecipientError] = useState<string | null>(null);
  const testSending =
    (useStateValue(ADMIN_STATE.integrations.comms.testSending) as boolean | undefined) ?? false;
  const testResult = useStateValue(ADMIN_STATE.integrations.comms.testResult) as
    CommsTestEmailResult | null | undefined;

  function sendTestEmail() {
    if (pending || testSending) return;
    const parsed = commsTestEmailInputSchema.safeParse({
      recipient: testRecipient.trim(),
      subject: labels.testEmailSubject,
      body: labels.testEmailBody,
    });
    if (!parsed.success) {
      setTestRecipientError(
        testRecipient.trim()
          ? labels.testEmailRecipientInvalidLabel
          : labels.testEmailRecipientRequiredLabel,
      );
      return;
    }
    setTestRecipientError(null);
    void execute({
      action: "sendCommsTestEmail",
      params: {
        recipient: parsed.data.recipient,
        subject: parsed.data.subject,
        body: parsed.data.body,
      },
    });
  }

  return (
    <>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (testSending || pending) return;
          clearSuccess();
          void submit({
            action: "saveIntegrationsComms",
            params: {
              emailProvider,
              apiKey: apiKey.trim() || undefined,
              fromEmail: fromEmail.trim() || undefined,
              fromName: fromName.trim() || undefined,
              mailgunDomain: mailgunDomain.trim() || undefined,
            },
          });
        }}
      >
        {mergeCatalogError(error, loadError) ? (
          <Alert variant="destructive">
            <AlertDescription>{mergeCatalogError(error, loadError)}</AlertDescription>
          </Alert>
        ) : null}
        {success ? (
          <Alert>
            <AlertDescription>{labels.successMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="comms-provider">{labels.providerLabel}</Label>
          <select
            id="comms-provider"
            className="flex h-9 w-full max-w-xs rounded-md border border-input bg-transparent px-3 py-1 text-sm"
            value={emailProvider}
            onChange={(e) => setEmailProvider(e.target.value as CommsProviderName)}
          >
            {COMMS_EMAIL_PROVIDERS.map((provider) => (
              <option key={provider} value={provider}>
                {labels.providerLabels[provider] ?? provider}
              </option>
            ))}
            {COMMS_SMS_PROVIDERS.map((provider) => (
              <option key={provider} value={provider}>
                {labels.providerLabels[provider] ?? provider}
              </option>
            ))}
          </select>
          {loaded.hasOrgKey ? (
            <p className="text-xs text-muted-foreground">{labels.configuredBadgeLabel}</p>
          ) : null}
        </div>

        <div className="space-y-2">
          <Label htmlFor="comms-api-key">{labels.apiKeyLabel}</Label>
          <Input
            id="comms-api-key"
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              loaded.hasOrgKey ? labels.apiKeyPlaceholderExisting : labels.apiKeyPlaceholderNew
            }
          />
        </div>

        {emailProvider === "mailgun" ? (
          <div className="space-y-2">
            <Label htmlFor="comms-mailgun-domain">{labels.mailgunDomainLabel}</Label>
            <Input
              id="comms-mailgun-domain"
              value={mailgunDomain}
              onChange={(e) => setMailgunDomain(e.target.value)}
              placeholder={labels.mailgunDomainPlaceholder}
            />
          </div>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="comms-from-email">{labels.fromEmailLabel}</Label>
          <Input
            id="comms-from-email"
            type="email"
            value={fromEmail}
            onChange={(e) => setFromEmail(e.target.value)}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="comms-from-name">{labels.fromNameLabel}</Label>
          <Input
            id="comms-from-name"
            value={fromName}
            onChange={(e) => setFromName(e.target.value)}
          />
        </div>

        <Button type="submit" disabled={pending || testSending}>
          {pending ? labels.savingLabel : labels.saveLabel}
        </Button>
      </form>

      <section className="mt-6 space-y-3 border-t pt-5">
        <div className="space-y-1">
          <h3 className="text-sm font-medium">{labels.testEmailTitle}</h3>
          <p className="text-xs text-muted-foreground">{labels.testEmailHint}</p>
        </div>
        <p className="text-xs text-muted-foreground">
          {loaded.verificationState === "stale"
            ? labels.lastVerifiedStaleMessage
            : loaded.lastVerifiedAt
              ? fillTemplate(labels.lastVerifiedTemplate, {
                  when: new Date(loaded.lastVerifiedAt).toLocaleString(),
                  result:
                    loaded.lastVerifiedResult === "queued"
                      ? labels.lastVerifiedResultQueuedLabel
                      : labels.lastVerifiedResultSentLabel,
                })
              : labels.notVerifiedMessage}
        </p>
        {testResult ? (
          <Alert variant={testResult.status === "failed" ? "destructive" : "default"}>
            <AlertDescription>{testResultMessage(labels, testResult)}</AlertDescription>
          </Alert>
        ) : null}
        <form
          className="flex flex-wrap items-end gap-2"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            sendTestEmail();
          }}
        >
          <div className="min-w-[16rem] flex-1 space-y-1">
            <Label htmlFor="comms-test-recipient">{labels.testEmailRecipientLabel}</Label>
            <Input
              id="comms-test-recipient"
              type="email"
              autoComplete="off"
              value={testRecipient}
              placeholder={labels.testEmailRecipientPlaceholder}
              onChange={(e) => {
                setTestRecipient(e.target.value);
                if (testRecipientError) setTestRecipientError(null);
              }}
            />
            {testRecipientError ? (
              <p role="alert" className="text-xs text-destructive">
                {testRecipientError}
              </p>
            ) : null}
          </div>
          <Button type="submit" variant="outline" disabled={testSending || pending}>
            {testSending ? labels.testEmailSendingLabel : labels.testEmailSendLabel}
          </Button>
        </form>
      </section>
    </>
  );
}

export function IntegrationsCommsFormBody({ props }: ComponentCtx<IntegrationsCommsLabels>) {
  const labels = props;

  useMountAction("loadIntegrationsComms");

  const loaded = useStateValue(ADMIN_STATE.integrations.comms.loaded) as
    IntegrationsCommsLoaded | null | undefined;
  const loading =
    (useStateValue(ADMIN_STATE.integrations.comms.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.integrations.comms.error) as
    string | null | undefined;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        {loading || !loaded ? (
          <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
        ) : (
          <IntegrationsCommsFields
            key={loaded.loadedAt}
            loaded={loaded}
            labels={labels}
            loadError={loadError}
          />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the editing surface
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function IntegrationsCommsForm(props: ComponentCtx<IntegrationsCommsLabels>) {
  const write = useAdminRouteState("integrations");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <IntegrationsCommsFormBody {...props} />
    </AdminWriteScope>
  );
}
