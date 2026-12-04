import type { TenantSettingsService } from "../../../../kernel/documents/ports";
import type { MachineEngine } from "../../ports";

export interface MachineRouteDeps {
  /** The cart's machine name, from the composition root's manifest (VER-04); core no longer imports it from the vertical. */
  cartMachineName: string;
  engine: MachineEngine;
  tenantSettings: Pick<TenantSettingsService, "get">;
}
