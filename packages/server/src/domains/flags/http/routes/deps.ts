import type { CursorCodec } from "../../../../kernel/http/pagination";
import type { FlagService } from "../../ports";

export interface FlagRouteDeps {
  service: FlagService;
  /** Fixed-key codec for tests; the route resolves the deployment codec when absent. */
  cursorCodec?: CursorCodec;
  /** Trusted server-side audience membership lookup for evaluate-as-subject preview. */
  resolvePreviewAudienceKeys?: (orgId: string, accountId: string) => Promise<string[]>;
}
