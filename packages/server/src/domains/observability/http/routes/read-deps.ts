import type { CursorCodec } from "../../../../kernel/http/pagination";
import type { ObservabilityReadService } from "../../read-service";

export interface ObservabilityReadRouteDeps {
  service: ObservabilityReadService;
  cursorCodec?: CursorCodec;
  now?: () => Date;
}
