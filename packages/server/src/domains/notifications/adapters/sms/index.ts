import type { CommsProviderName } from "../../../secrets/ports";
import { createAdapterRegistry } from "../provider-registry";
import type { SmsSenderPort } from "./ports";
import { createTwilioSmsSender } from "./twilio";

const smsFactories: Readonly<Partial<Record<CommsProviderName, () => SmsSenderPort>>> = {
  twilio: createTwilioSmsSender,
};

export const getSmsSender = createAdapterRegistry("SMS", smsFactories);
