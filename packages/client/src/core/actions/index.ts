import { agentReviewActions } from "./agent-review";
import { agentWorkspaceActions } from "./agent-workspace";
import { agentActions } from "./agents";
import { analyticsActions } from "./analytics";
import { audienceActions } from "./audiences";
import { authActions } from "./auth";
import { contentActions } from "./content";
import { contentPickerActions } from "./content-picker";
import { errorsActions } from "./errors";
import { flagActions } from "./flags";
import { formsActions } from "./forms";
import { formsAdminActions } from "./forms-admin";
import { integrationsActions } from "./integrations";
import { layoutActions } from "./layout";
import { llmActions } from "./llm";
import { navigationActions } from "./navigation";
import { notificationActions } from "./notifications";
import { overviewActions } from "./overview";
import { platformActions } from "./platform";
import { platformAdminActions } from "./platform-admin";
import { platformLlmActions } from "./platform-llm";
import { requestsActions } from "./requests";
import { routingActions } from "./routing";
import { scheduleActions, scheduleCreateActions } from "./schedules";
import { scopeActions } from "./scope";
import { sessionsActions } from "./sessions";
import { signupActions } from "./signup";
import { siteLocaleActions } from "./site-locales";
import { teamActions } from "./team";
import type { CatalogActionMap } from "./types";
import { userPreferencesActions } from "./user-preferences";
import { workflowActions } from "./workflows";

export const coreActionHandlers = {
  ...navigationActions,
  ...authActions,
  ...audienceActions,
  ...contentActions,
  ...contentPickerActions,
  ...layoutActions,
  ...teamActions,
  ...agentActions,
  ...agentReviewActions,
  ...agentWorkspaceActions,
  ...scopeActions,
  ...signupActions,
  ...siteLocaleActions,
  ...userPreferencesActions,
  ...routingActions,
  ...sessionsActions,
  ...requestsActions,
  ...errorsActions,
  ...analyticsActions,
  ...platformActions,
  ...platformAdminActions,
  ...scheduleActions,
  ...scheduleCreateActions,
  ...flagActions,
  ...integrationsActions,
  ...llmActions,
  ...platformLlmActions,
  ...notificationActions,
  ...overviewActions,
  ...formsActions,
  ...formsAdminActions,
  ...workflowActions,
} satisfies CatalogActionMap;

export type CoreActionName = keyof typeof coreActionHandlers;
