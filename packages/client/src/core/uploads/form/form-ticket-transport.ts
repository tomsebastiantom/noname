import { formUploadTicketStatePath } from "../../forms-state";
import type { UploadTicketAsk, UploadTicketGrantLike, UploadTransport } from "../upload-contract";
import { putToSignedStorage } from "./storage-put";

/**
 * The form path's `UploadTransport`: asks the catalog for a ticket and lets the storage transport perform the PUT.
 *
 * `requestFormUploadTicket` mints the grant server-side (tenancy, quota, single use) and writes it into `$state`
 * keyed by the requestId; this module reads exactly that slot. The raw fetch stays isolated in `storage-put.ts`.
 */

export interface FormUploadTicketTransportDeps {
  /** Executes the `requestFormUploadTicket` catalog action with the ticket ask and requestId. */
  execute: (binding: {
    action: "requestFormUploadTicket";
    params: Record<string, unknown>;
  }) => Promise<unknown>;
  /** Reads the grant the action wrote into `$state` at `formUploadTicketStatePath(requestId)`. */
  getState: (path: string) => unknown;
  /** Thrown when the action completed without writing a grant (rendered as the ticket-refused fallback label). */
  missingGrantMessage: string;
  /** Injectable for tests; defaults to a module-local counter shared by all form transports. */
  nextRequestId?: () => string;
}

let uploadRequestCounter = 0;

function nextUploadRequestId(): string {
  uploadRequestCounter += 1;
  return `upload-${Date.now()}-${uploadRequestCounter}`;
}

export function createFormTicketTransport(deps: FormUploadTicketTransportDeps): UploadTransport {
  const nextRequestId = deps.nextRequestId ?? nextUploadRequestId;
  return {
    requestTicket: async (ask: UploadTicketAsk): Promise<UploadTicketGrantLike> => {
      const requestId = nextRequestId();
      await deps.execute({
        action: "requestFormUploadTicket",
        params: { ...ask, requestId },
      });
      const grant = deps.getState(formUploadTicketStatePath(requestId)) as
        | UploadTicketGrantLike
        | undefined;
      if (!grant) throw new Error(deps.missingGrantMessage);
      return grant;
    },
    put: (url, headers, body) => putToSignedStorage({ uploadUrl: url, headers }, body),
  };
}
