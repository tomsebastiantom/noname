import type { CommsProviderName } from "../../../secrets/ports";
import type { EmailSenderPort } from "../../ports";
import { createAdapterRegistry } from "../provider-registry";
import { createBrevoEmailSender } from "./brevo";
import { createMailgunEmailSender } from "./mailgun";
import { createPostmarkEmailSender } from "./postmark";
import { createResendEmailSender } from "./resend";
import { createSendGridEmailSender } from "./sendgrid";
import { createSesEmailSender } from "./ses";

const emailFactories: Readonly<Partial<Record<CommsProviderName, () => EmailSenderPort>>> = {
  ses: createSesEmailSender,
  resend: createResendEmailSender,
  sendgrid: createSendGridEmailSender,
  mailgun: createMailgunEmailSender,
  postmark: createPostmarkEmailSender,
  brevo: createBrevoEmailSender,
};

export const getEmailSender = createAdapterRegistry("email", emailFactories);
