import type { CommsProviderName } from "@noname/contracts";
import { createAdapterRegistry } from "../provider-registry";
import type { SmsSenderPort } from "./ports";
import { createTwilioSmsSender } from "./twilio";

const smsFactories: Readonly<Partial<Record<CommsProviderName, () => SmsSenderPort>>> = {
  twilio: createTwilioSmsSender,
};

export const getSmsSender = createAdapterRegistry("SMS", smsFactories);
