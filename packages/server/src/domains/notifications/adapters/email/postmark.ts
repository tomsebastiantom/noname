import { ServiceUnavailableError, ValidationError } from "../../../../kernel/errors/domain-error";
import type { CommsCredentials } from "../../../secrets/ports";
import type { EmailSenderPort, SendEmailInput } from "../../ports";
import { sendViaProvider } from "../http";
import { providerFetch } from "./provider-fetch";

export function createPostmarkEmailSender(): EmailSenderPort {
  return {
    async send(credentials: CommsCredentials, input: SendEmailInput & { from?: string }) {
      if (credentials.provider !== "postmark") {
        throw new ServiceUnavailableError(
          `Postmark sender cannot send via ${credentials.provider}`,
        );
      }

      const from = input.from ?? credentials.fromEmail;
      if (!from) {
        throw new ValidationError("from", "address required — set comms fromEmail in integrations");
      }

      const response = await sendViaProvider("postmark", "Postmark", () =>
        providerFetch("https://api.postmarkapp.com/email", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            "X-Postmark-Server-Token": credentials.apiKey,
          },
          body: JSON.stringify({
            From: from,
            To: input.to,
            Subject: input.subject,
            HtmlBody: input.html,
            ...(input.text ? { TextBody: input.text } : {}),
            ...(input.headers && Object.keys(input.headers).length > 0
              ? {
                  Headers: Object.entries(input.headers).map(([Name, Value]) => ({ Name, Value })),
                }
              : {}),
          }),
        }),
      );

      const body = (await response.json()) as { MessageID?: string };
      return { provider: "postmark", messageId: body.MessageID ?? "" };
    },
  };
}
