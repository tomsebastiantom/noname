import { AccountAdminForm } from "./components/account/AccountAdminForm";
import { AccountPage } from "./components/account/AccountPage";
import { DisplayLanguageForm } from "./components/account/DisplayLanguageForm";
import { AgentCreateComposer } from "./components/agents/AgentCreateComposer";
import { AgentLauncher } from "./components/agents/AgentLauncher";
import { AgentPolicyForm } from "./components/agents/AgentPolicyForm";
import { AgentReviewQueue } from "./components/agents/AgentReviewQueue";
import { AgentRunWorkspace } from "./components/agents/AgentRunWorkspace";
import { AgentsAdminForm } from "./components/agents/AgentsAdminForm";
import { AnalyticsEventsAdmin } from "./components/analytics/AnalyticsEventsAdmin";
import { AudiencesAdmin } from "./components/audiences/AudiencesAdmin";
import { AuthSettingsForm } from "./components/auth-settings/AuthSettingsForm";
import { ContentEntryAdmin } from "./components/content/ContentEntryAdmin";
import { FeatureFlagsAdmin } from "./components/flags/FeatureFlagsAdmin";
import { FormsAdmin } from "./components/forms/FormsAdmin";
import { CommsContactsAdmin } from "./components/integrations/CommsContactsAdmin";
import { CommsDeliveriesAdmin } from "./components/integrations/CommsDeliveriesAdmin";
import { CommsInboxAdmin } from "./components/integrations/CommsInboxAdmin";
import { IntegrationsCommsForm } from "./components/integrations/IntegrationsCommsForm";
import { IntegrationsOAuthForm } from "./components/integrations/IntegrationsOAuthForm";
import { LlmSettingsAdmin } from "./components/integrations/LlmSettingsAdmin";
import { WebhookSubscriptionsAdmin } from "./components/integrations/WebhookSubscriptionsAdmin";
import { LayoutEntryAdmin } from "./components/layout/LayoutEntryAdmin";
import { LoginBrandingForm } from "./components/layout/LoginBrandingForm";
import { PageEntryAdmin } from "./components/pages/PageEntryAdmin";
import { AdminRoutesManager } from "./components/platform/AdminRoutesManager";
import { PlatformAdminFallbackForm } from "./components/platform/PlatformAdminFallbackForm";
import { PlatformLlmAdmin } from "./components/platform/PlatformLlmAdmin";
import { PlatformTenantOnboarding } from "./components/platform/PlatformTenantOnboarding";
import { PlatformTenantsAdmin } from "./components/platform/PlatformTenantsAdmin";
import { SessionReplayAdmin } from "./components/replay/SessionReplayAdmin";
import { SchedulesAdmin } from "./components/schedules/SchedulesAdmin";
import { SiteDomainForm } from "./components/settings/SiteDomainForm";
import { SiteLocalesForm } from "./components/settings/SiteLocalesForm";
import { AdminCollapsibleSection } from "./components/shared/AdminCollapsibleSection";
import { AdminTab, AdminTabs } from "./components/shared/AdminTabs";
import { NoAccessPanel } from "./components/shared/NoAccessPanel";
import { AdminHome } from "./components/shell/AdminHome";
import { AdminShell } from "./components/shell/AdminShell";
import { AccessAdmin, AccessTab } from "./components/team/AccessAdmin";
import { AccountSecurityForm } from "./components/team/AccountSecurityForm";
import { ScopeAdminForm } from "./components/team/ScopeAdminForm";
import { UsersAdminForm } from "./components/team/UsersAdminForm";
import { TracesAdmin } from "./components/traces/TracesAdmin";
import { WorkflowEditorAdmin } from "./components/workflows/WorkflowEditorAdmin";
import { WorkflowsAdmin } from "./components/workflows/WorkflowsAdmin";

export { AccountAdminForm } from "./components/account/AccountAdminForm";
export { AccountPage } from "./components/account/AccountPage";
export { DisplayLanguageForm } from "./components/account/DisplayLanguageForm";
export { AgentCreateComposer } from "./components/agents/AgentCreateComposer";
export { AgentLauncher } from "./components/agents/AgentLauncher";
export { AgentPolicyForm } from "./components/agents/AgentPolicyForm";
export { AgentReviewQueue } from "./components/agents/AgentReviewQueue";
export { AgentRunWorkspace } from "./components/agents/AgentRunWorkspace";
export { AgentsAdminForm } from "./components/agents/AgentsAdminForm";
export { AnalyticsEventsAdmin } from "./components/analytics/AnalyticsEventsAdmin";
export { AudiencesAdmin } from "./components/audiences/AudiencesAdmin";
export { AuthSettingsForm } from "./components/auth-settings/AuthSettingsForm";
export { ContentEntryAdmin } from "./components/content/ContentEntryAdmin";
export { FeatureFlagsAdmin } from "./components/flags/FeatureFlagsAdmin";
export { FormsAdmin } from "./components/forms/FormsAdmin";
export { CommsContactsAdmin } from "./components/integrations/CommsContactsAdmin";
export { CommsDeliveriesAdmin } from "./components/integrations/CommsDeliveriesAdmin";
export { CommsInboxAdmin } from "./components/integrations/CommsInboxAdmin";
export { IntegrationsCommsForm } from "./components/integrations/IntegrationsCommsForm";
export { IntegrationsOAuthForm } from "./components/integrations/IntegrationsOAuthForm";
export { LlmSettingsAdmin } from "./components/integrations/LlmSettingsAdmin";
export { WebhookSubscriptionsAdmin } from "./components/integrations/WebhookSubscriptionsAdmin";
export { LayoutEntryAdmin } from "./components/layout/LayoutEntryAdmin";
export { LoginBrandingForm } from "./components/layout/LoginBrandingForm";
export { PageEntryAdmin } from "./components/pages/PageEntryAdmin";
export { AdminRoutesManager } from "./components/platform/AdminRoutesManager";
export { PlatformAdminFallbackForm } from "./components/platform/PlatformAdminFallbackForm";
export { PlatformTenantOnboarding } from "./components/platform/PlatformTenantOnboarding";
export { SessionReplayAdmin } from "./components/replay/SessionReplayAdmin";
export { SiteDomainForm } from "./components/settings/SiteDomainForm";
export { SiteLocalesForm } from "./components/settings/SiteLocalesForm";
export { AdminCollapsibleSection } from "./components/shared/AdminCollapsibleSection";
export { AdminTab, AdminTabs } from "./components/shared/AdminTabs";
export { AdminHome } from "./components/shell/AdminHome";
export { AdminNav } from "./components/shell/AdminNav";
export { AdminPageHeader } from "./components/shell/AdminPageHeader";
export { AdminShell } from "./components/shell/AdminShell";
export { AccessAdmin, AccessTab } from "./components/team/AccessAdmin";
export { AccountSecurityForm } from "./components/team/AccountSecurityForm";
export { ScopeAdminForm } from "./components/team/ScopeAdminForm";
export { UsersAdminForm } from "./components/team/UsersAdminForm";
export { TracesAdmin } from "./components/traces/TracesAdmin";
export { WorkflowEditorAdmin } from "./components/workflows/WorkflowEditorAdmin";
export { WorkflowsAdmin } from "./components/workflows/WorkflowsAdmin";

/** json-render component map for platform admin panels. */
export const adminComponents = {
  AdminShell,
  AccessAdmin,
  AccessTab,
  AdminTabs,
  AdminTab,
  AdminCollapsibleSection,
  NoAccessPanel,
  AuthSettingsForm,
  IntegrationsCommsForm,
  CommsDeliveriesAdmin,
  CommsContactsAdmin,
  CommsInboxAdmin,
  WebhookSubscriptionsAdmin,
  LlmSettingsAdmin,
  IntegrationsOAuthForm,
  LoginBrandingForm,
  AccountPage,
  AccountAdminForm,
  DisplayLanguageForm,
  AccountSecurityForm,
  UsersAdminForm,
  AgentsAdminForm,
  AgentLauncher,
  AgentCreateComposer,
  AgentRunWorkspace,
  AgentReviewQueue,
  AgentPolicyForm,
  ScopeAdminForm,
  FeatureFlagsAdmin,
  AudiencesAdmin,
  ContentEntryAdmin,
  LayoutEntryAdmin,
  PageEntryAdmin,
  AdminRoutesManager,
  AdminHome,
  SessionReplayAdmin,
  AnalyticsEventsAdmin,
  TracesAdmin,
  PlatformTenantsAdmin,
  PlatformTenantOnboarding,
  PlatformLlmAdmin,
  PlatformAdminFallbackForm,
  SchedulesAdmin,
  FormsAdmin,
  SiteDomainForm,
  SiteLocalesForm,
  WorkflowsAdmin,
  WorkflowEditorAdmin,
};
