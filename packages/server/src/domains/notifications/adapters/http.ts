import { ProviderSendError } from "../../../kernel/errors/provider-send-error";

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Runs one provider HTTP call and turns both failure shapes into a `ProviderSendError`:
 * the transport never answered (status `null`, retryable) or it answered with a status.
 *
 * The response body is included in the message because it is what a support engineer needs; the
 * status is what failover needs, and it is carried as a field rather than parsed back out.
 */
export async function sendViaProvider(
  provider: string,
  label: string,
  request: () => Promise<Response>,
): Promise<Response> {
  let response: Response;
  try {
    response = await request();
  } catch (err) {
    throw new ProviderSendError(provider, null, `${label} request failed: ${messageOf(err)}`, {
      cause: err,
    });
  }

  if (!response.ok) {
    const detail = await response.text();
    throw new ProviderSendError(
      provider,
      response.status,
      `${label} send failed (${response.status}): ${detail}`,
    );
  }

  return response;
}
