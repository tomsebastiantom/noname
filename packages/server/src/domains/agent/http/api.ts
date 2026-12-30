import { Hono } from "hono";
import type { AgentRouteDeps } from "./routes/deps";
import { registerAgentDraftRoutes } from "./routes/drafts";
import { registerAgentKillSwitchRoutes } from "./routes/kill-switches";
import { registerAgentPagePublishRoutes } from "./routes/page-publish";
import { registerAgentRegistryRoutes } from "./routes/registry";
import { registerAgentReviewRoutes } from "./routes/review";
import { registerAgentTaskRoutes } from "./routes/tasks";

export function createAgentRoutes(deps: AgentRouteDeps) {
  const routes = new Hono();

  registerAgentTaskRoutes(routes, {
    service: deps.service,
    registryStorage: deps.registryStorage,
    layoutPatchRevert: deps.layoutPatchRevert,
    taskStorage: deps.taskStorage,
    now: deps.now,
    drafts: deps.drafts,
    ...(deps.pagePublisher ? { pagePublisher: deps.pagePublisher } : {}),
    ...(deps.documentAccess ? { documentAccess: deps.documentAccess } : {}),
    ...(deps.audit ? { audit: deps.audit } : {}),
    ...(deps.traces ? { traces: deps.traces } : {}),
    cursorCodec: deps.cursorCodec,
    identity: deps.identity,
  });
  if (deps.registry) {
    registerAgentRegistryRoutes(routes, deps.registry, deps.killSwitches, {
      ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
      identity: deps.identity,
    });
  }
  // Drafts and switches need the registry to know whose work a reviewer may decide; both routes return 503 when
  // their service is not wired (a deployment without the migration, or a test that only exercises tasks).
  if (deps.drafts && deps.registryStorage) {
    registerAgentDraftRoutes(routes, {
      draftService: deps.drafts,
      registryStorage: deps.registryStorage,
      taskStorage: deps.taskStorage,
      identity: deps.identity,
      ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
    });
    registerAgentReviewRoutes(routes, {
      service: deps.service,
      registryStorage: deps.registryStorage,
      taskStorage: deps.taskStorage,
      draftService: deps.drafts,
      identity: deps.identity,
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.audit ? { audit: deps.audit } : {}),
      ...(deps.onReviewRequested ? { onReviewRequested: deps.onReviewRequested } : {}),
      pagePublishEnabled: deps.pagePublisher !== undefined,
      ...(deps.tenantSettings ? { tenantSettings: deps.tenantSettings } : {}),
      ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
    });
    if (deps.pagePublisher) {
      registerAgentPagePublishRoutes(routes, {
        service: deps.service,
        registryStorage: deps.registryStorage,
        draftService: deps.drafts,
        pagePublisher: deps.pagePublisher,
        ...(deps.audit ? { audit: deps.audit } : {}),
      });
    }
  }
  if (deps.killSwitches && deps.registryStorage) {
    registerAgentKillSwitchRoutes(routes, {
      service: deps.killSwitches,
      registryStorage: deps.registryStorage,
      identity: deps.identity,
      ...(deps.cursorCodec ? { cursorCodec: deps.cursorCodec } : {}),
    });
  }

  return routes;
}
