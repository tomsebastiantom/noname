import type { TenantSettingsService } from "../../../../kernel/documents/ports";
import type { AggregateRuntime } from "../../ports";

export interface RuntimeRouteDeps {
  /** The cart's aggregate name, from the composition root's manifest (VER-04); core no longer imports it from the vertical. */
  cartAggregateType: string;
  engine: AggregateRuntime;
  tenantSettings: Pick<TenantSettingsService, "get">;
}
