import { SESClient, SendEmailCommand, type SendEmailCommandOutput } from "@aws-sdk/client-ses";
import { ServiceUnavailableError, ValidationError } from "../../../../kernel/errors/domain-error";
import type { CommsCredentials } from "../../../secrets/ports";
import type { EmailSenderPort, SendEmailInput } from "../../ports";
import { ProviderSendError } from "../../../../kernel/errors/provider-send-error";

export function createSesEmailSender(): EmailSenderPort {
  return {
    async send(credentials: CommsCredentials, input: SendEmailInput & { from?: string }) {
      if (credentials.provider !== "ses") {
        throw new ServiceUnavailableError(`SES sender cannot send via ${credentials.provider}`);
      }
      if (!credentials.secretKey) {
        throw new ValidationError("secretKey", "SES requires secretKey in Vault comms payload");
      }

      const region = credentials.region ?? process.env.AWS_REGION ?? "us-east-1";
      const from =
        input.from ??
        (credentials.fromName && credentials.fromEmail
          ? `${credentials.fromName} <${credentials.fromEmail}>`
          : credentials.fromEmail);
      if (!from) {
        throw new ValidationError("from", "address required — set comms fromEmail in integrations");
      }

      const client = new SESClient({
        region,
        credentials: {
          accessKeyId: credentials.apiKey,
          secretAccessKey: credentials.secretKey,
        },
      });

      let result: SendEmailCommandOutput;
      try {
        result = await client.send(
          new SendEmailCommand({
            Source: from,
            Destination: { ToAddresses: [input.to] },
            Message: {
              Subject: { Data: input.subject, Charset: "UTF-8" },
              Body: {
                Html: { Data: input.html, Charset: "UTF-8" },
                ...(input.text ? { Text: { Data: input.text, Charset: "UTF-8" } } : {}),
              },
            },
          }),
        );
      } catch (err) {
        const awsError = err as {
          $metadata?: { httpStatusCode?: number };
          name?: string;
          message?: string;
        };
        // SES reports throttling as a 400 with a `Throttling*` name; it is retryable like a 429.
        const status = /throttl/i.test(awsError.name ?? "")
          ? 429
          : (awsError.$metadata?.httpStatusCode ?? null);
        throw new ProviderSendError(
          "ses",
          status,
          `SES send failed${status ? ` (${status})` : ""}: ${awsError.message ?? String(err)}`,
          { cause: err },
        );
      }

      return {
        provider: "ses",
        messageId: result.MessageId ?? "",
      };
    },
  };
}
