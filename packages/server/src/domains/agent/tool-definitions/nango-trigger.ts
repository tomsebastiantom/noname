import { z } from "zod";
import type { IntegrationsService } from "../../integrations/ports";
import { defineAgentTool } from "./definition";

export function createNangoTriggerDefinition(
  integrations: Pick<IntegrationsService, "triggerOAuthAction">,
  orgId: string,
) {
  return defineAgentTool({
    id: "nango_trigger",
    description: "Call a connected OAuth integration action via Nango",
    effect: "apply" as const,
    inputSchema: z.object({
      integrationId: z.string().trim().min(1).max(128),
      actionName: z.string().trim().min(1).max(128),
      input: z.record(z.string(), z.unknown()).optional(),
    }),
    execute: async ({ integrationId, actionName, input }) => {
      const result = await integrations.triggerOAuthAction(
        orgId,
        integrationId,
        actionName,
        input ?? {},
      );
      return { result };
    },
  });
}
