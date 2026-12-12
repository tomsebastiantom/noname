import type { TenantSettingsService } from "../../../../kernel/documents/ports";
import type { StateMachineRuntime } from "../../ports";

export interface RuntimeRouteDeps {
  /** The cart's aggregate name, from the composition root's manifest (VER-04); core no longer imports it from the vertical. */
  cartStateMachineType: string;
  engine: StateMachineRuntime;
  tenantSettings: Pick<TenantSettingsService, "get">;
}
