/** json-render $state paths for admin panels (load actions write, components read). */
export const ADMIN_STATE = {
  overview: {
    data: "/admin/overview/data",
    loading: "/admin/overview/loading",
    error: "/admin/overview/error",
  },
  forms: {
    list: "/admin/forms/list",
    /** The form list's forward continuation (shared cursor page). */
    listNextCursor: "/admin/forms/listNextCursor",
    /** The visited cursor stack for Previous (first page is `null`). */
    listCursors: "/admin/forms/listCursors",
    loading: "/admin/forms/loading",
    error: "/admin/forms/error",
    /** The form-list read failure, kept separate from write-action `error` so Retry reloads the list. */
    listError: "/admin/forms/listError",
    notice: "/admin/forms/notice",
    submissions: "/admin/forms/submissions",
    /** Cursor history from the submissions CursorPager (`[null]` is page one). */
    submissionsCursors: "/admin/forms/submissionsCursors",
    submissionsLoading: "/admin/forms/submissionsLoading",
    submissionsError: "/admin/forms/submissionsError",
    csv: "/admin/forms/csv",
    locales: "/admin/forms/locales",
    defaultLocale: "/admin/forms/defaultLocale",
    /** The distribution descriptor for the form being shared (canonical/embed/popup + snippets). */
    share: "/admin/forms/share",
    /** The QR as an SVG document (text), fetched because the route answers `image/svg+xml`. */
    qr: "/admin/forms/qr",
    shareLoading: "/admin/forms/shareLoading",
    shareError: "/admin/forms/shareError",
    /** The form's saved export presets, for the submissions view's picker. */
    presets: "/admin/forms/presets",
    /** Set when the preset list could not be loaded — a save is still an upsert, but the operator must see the gap. */
    presetsError: "/admin/forms/presetsError",
    /**
     * The AI authoring view (RFC-FORM-004 A3), in this registry rather than a second one beside it: a path
     * string that lives away from its readers is a path string that drifts.
     *
     * `proposal` is the parsed `generatedFormSchema`; `error` an `{ code, message, status }` (never a bare
     * string — the surface prints the code); `applied` the row an apply wrote, which the panel consumes to
     * open the editor and then clears; `baseline` is the digest of the stored draft **at generation time**
     * (regeneration only), the value the apply-time concurrency re-read is compared against.
     */
    ai: {
      proposal: "/admin/forms/ai/proposal",
      error: "/admin/forms/ai/error",
      loading: "/admin/forms/ai/loading",
      applied: "/admin/forms/ai/applied",
      baseline: "/admin/forms/ai/baseline",
    },
    /** The tenant's stored bytes vs. its cap (`forms.upload.usage`) for the retention/quota panel. */
    usage: "/admin/forms/usage",
    usageError: "/admin/forms/usageError",
    /** The last bulk call's per-id outcome, or the refusal that stopped it. */
    bulkResult: "/admin/forms/bulkResult",
    bulkLoading: "/admin/forms/bulkLoading",
    bulkError: "/admin/forms/bulkError",
    /** Whether the last retention save succeeded (the panel says "publish to apply"). */
    retentionSaved: "/admin/forms/retentionSaved",
    retentionError: "/admin/forms/retentionError",
    /** True while the retention save is in flight, so the panel cannot issue two whole-settings writes. */
    retentionLoading: "/admin/forms/retentionLoading",
    /**
     * The password gate (RFC-FORM-003 §5.3): whether the last save succeeded, its refusal, and whether one is in
     * flight (one click, one write — the control is a credential, not a preference).
     */
    passwordSaved: "/admin/forms/passwordSaved",
    passwordError: "/admin/forms/passwordError",
    passwordLoading: "/admin/forms/passwordLoading",
  },
  schedules: {
    list: "/admin/schedules/list",
    loading: "/admin/schedules/loading",
    error: "/admin/schedules/error",
    /** The schedule-list read failure, kept separate from write-action errors. */
    listError: "/admin/schedules/listError",
    notice: "/admin/schedules/notice",
  },
  platform: {
    tenants: "/admin/platform/tenants",
    rows: "/admin/platform/rows",
    loading: "/admin/platform/loading",
    error: "/admin/platform/error",
    /** The tenant-list read failure, kept separate from operator action errors. */
    listError: "/admin/platform/listError",
    notice: "/admin/platform/notice",
    promoteResult: "/admin/platform/promoteResult",
    history: "/admin/platform/history",
    historyOrgId: "/admin/platform/historyOrgId",
    showRetired: "/admin/platform/showRetired",
  },
  platformOnboarding: {
    /** The typed `{orgId, state, steps, invite?}` result of the last successful create, plus its inputs. */
    result: "/admin/platform/onboarding/result",
    /** The latest provisioning record fetched by "Refresh status" (overlaid on the create result). */
    refreshed: "/admin/platform/onboarding/refreshed",
    refreshing: "/admin/platform/onboarding/refreshing",
    refreshError: "/admin/platform/onboarding/refreshError",
    loading: "/admin/platform/onboarding/loading",
    error: "/admin/platform/onboarding/error",
  },
  /**
   * Self-serve signup outcomes. `/signup` is a public page, but it renders through the same catalog
   * action surface as every other spec: the handlers write structured outcomes here and the form reads
   * them after `execute`, so the component never calls the signup wire layer itself.
   */
  signup: {
    request: "/signup/request",
    verify: "/signup/verify",
    status: "/signup/status",
    retry: "/signup/retry",
    slug: "/signup/slug",
  },
  platformAdmin: {
    /** Cursor page snapshot for platform admin routes (mirrored by the shared CursorPager). */
    routes: "/admin/platformAdmin/routes",
    /** Cursor page snapshot for platform admin panels. */
    panels: "/admin/platformAdmin/panels",
    /** Cursor page snapshot for the published versions of the selected document. */
    versions: "/admin/platformAdmin/versions",
    /** On-demand panel detail for the route editor's capability/surface compatibility check. */
    panelReference: "/admin/platformAdmin/panelReference",
    /** The route or panel DTO being edited, or null when the editor is closed. */
    selection: "/admin/platformAdmin/selection",
    /** Structured notice for the last successful mutation. */
    notice: "/admin/platformAdmin/notice",
    /** Last mutation error ({code,message,status?}); typed so the panel can show server codes. */
    error: "/admin/platformAdmin/error",
    busy: "/admin/platformAdmin/busy",
  },
  team: {
    users: "/admin/team/users",
    /** The last invite's typed warnings (welcome not queued), shown beside the roster. */
    inviteWarnings: "/admin/team/inviteWarnings",
    /** Forward cursor for the next team-roster page; null on the final page. */
    nextCursor: "/admin/team/nextCursor",
    /** Cursor history from the shared CursorPager (`[null]` is page one). */
    pageCursors: "/admin/team/pageCursors",
    /** The roster's applied server search term (`q`), mirrored from the shared pager. */
    query: "/admin/team/query",
    loading: "/admin/team/loading",
    error: "/admin/team/error",
  },
  routing: {
    currentPage: "/admin/routing/currentPage",
    loading: "/admin/routing/loading",
    error: "/admin/routing/error",
  },
  sessions: {
    /** One row per session in the window, unioned from analytics, errors, spans and replay chunks. */
    items: "/admin/sessions/items",
    /** Opaque keyset cursors from the server; both are real positions, not client history. */
    nextCursor: "/admin/sessions/nextCursor",
    previousCursor: "/admin/sessions/previousCursor",
    loading: "/admin/sessions/loading",
    error: "/admin/sessions/error",
    /** The selected session's identity/window/sections (replay only when permitted). */
    detail: "/admin/sessions/detail",
    detailLoading: "/admin/sessions/detailLoading",
    detailError: "/admin/sessions/detailError",
    selectedSessionId: "/admin/sessions/selectedSessionId",
    timeline: "/admin/sessions/timeline",
    timelineNextCursor: "/admin/sessions/timelineNextCursor",
    timelinePreviousCursor: "/admin/sessions/timelinePreviousCursor",
    timelineLoading: "/admin/sessions/timelineLoading",
    timelineError: "/admin/sessions/timelineError",
    errors: "/admin/sessions/errors",
    errorsNextCursor: "/admin/sessions/errorsNextCursor",
    errorsPreviousCursor: "/admin/sessions/errorsPreviousCursor",
    errorsLoading: "/admin/sessions/errorsLoading",
    errorsError: "/admin/sessions/errorsError",
    requests: "/admin/sessions/requests",
    requestsNextCursor: "/admin/sessions/requestsNextCursor",
    requestsPreviousCursor: "/admin/sessions/requestsPreviousCursor",
    requestsLoading: "/admin/sessions/requestsLoading",
    requestsError: "/admin/sessions/requestsError",
    /** The player's explicit outcome — loading/ready/empty/missing/unavailable/error — never "no events, so nothing". */
    playback: "/admin/sessions/playback",
    /** The tenant's retention policy as last read or saved, plus its usage. */
    retention: "/admin/sessions/retention",
    retentionLoading: "/admin/sessions/retentionLoading",
    retentionSaving: "/admin/sessions/retentionSaving",
    retentionError: "/admin/sessions/retentionError",
    retentionSaved: "/admin/sessions/retentionSaved",
    /** The last apply run's result (what the purge actually removed). */
    retentionApplied: "/admin/sessions/retentionApplied",
    /** The deployment's effective replay sampling + masking policy (from the SDK init source). */
    privacy: "/admin/sessions/privacy",
  },
  flags: {
    flags: "/admin/flags/rows",
    nextCursor: "/admin/flags/nextCursor",
    /** Exact count for the current filters, fetched with the list page. */
    total: "/admin/flags/total",
    /** Cursor history from the shared CursorPager: `[null]` is page 1, each Next appends its cursor. */
    pageCursors: "/admin/flags/pageCursors",
    loading: "/admin/flags/loading",
    error: "/admin/flags/error",
    /** The flag whose detail editor is open (null when the list-only view is showing). */
    selectedId: "/admin/flags/selectedId",
    /** The fresh byId read for the selected flag; the list rows are never edited in place. */
    selected: "/admin/flags/selected",
    selectedLoading: "/admin/flags/selectedLoading",
    selectedError: "/admin/flags/selectedError",
    /** One page of the selected flag's evaluation records (newest first). */
    history: "/admin/flags/history",
    historyNextCursor: "/admin/flags/historyNextCursor",
    historyPageCursors: "/admin/flags/historyPageCursors",
    historyLoading: "/admin/flags/historyLoading",
    historyError: "/admin/flags/historyError",
    /** One page of immutable flag edits (newest revision first). */
    revisions: "/admin/flags/revisions",
    revisionsNextCursor: "/admin/flags/revisionsNextCursor",
    revisionsPageCursors: "/admin/flags/revisionsPageCursors",
    revisionsLoading: "/admin/flags/revisionsLoading",
    revisionsError: "/admin/flags/revisionsError",
    revisionFilters: "/admin/flags/revisionFilters",
    /** Owner, usage, and derived stale state for the selected flag. */
    lifecycle: "/admin/flags/lifecycle",
    lifecycleLoading: "/admin/flags/lifecycleLoading",
    lifecycleError: "/admin/flags/lifecycleError",
    lifecycleSaving: "/admin/flags/lifecycleSaving",
    /** The evaluation endpoint answer for the selected flag: null before an attempt, [] when none returned. */
    evaluation: "/admin/flags/evaluation",
    evaluationLoading: "/admin/flags/evaluationLoading",
    evaluationError: "/admin/flags/evaluationError",
  },
  audiences: {
    definitions: "/admin/audiences/definitions",
    nextCursor: "/admin/audiences/nextCursor",
    pageCursors: "/admin/audiences/pageCursors",
    /** One page of the selected definition's version history (version ascending). */
    versions: "/admin/audiences/versions",
    versionsNextCursor: "/admin/audiences/versionsNextCursor",
    /** Cursor history from the versions CursorPager (`[null]` is page one). */
    versionsPageCursors: "/admin/audiences/versionsPageCursors",
    versionsLoading: "/admin/audiences/versionsLoading",
    versionsError: "/admin/audiences/versionsError",
    /** The definition whose versions the pager currently holds. */
    versionsAudienceKey: "/admin/audiences/versionsAudienceKey",
    activityTypes: "/admin/audiences/activityTypes",
    bindings: "/admin/audiences/bindings",
    performance: "/admin/audiences/performance",
    validation: "/admin/audiences/validation",
    loading: "/admin/audiences/loading",
    error: "/admin/audiences/error",
  },
  content: {
    loaded: "/admin/content/loaded",
    loading: "/admin/content/loading",
    error: "/admin/content/error",
    mediaAssets: "/admin/content/mediaAssets",
    mediaAssetsLoading: "/admin/content/mediaAssetsLoading",
    /** One media asset's preview metadata, keyed by asset id (the field reads it instead of calling the API). */
    assetPreviews: "/admin/content/assetPreviews",
    assetUploads: "/admin/content/assetUploads",
    entries: "/admin/content/entries",
    entryFields: "/admin/content/entryFields",
    backrefs: "/admin/content/backrefs",
  },
  layout: {
    loaded: "/admin/layout/loaded",
    loading: "/admin/layout/loading",
    error: "/admin/layout/error",
  },
  contentPicker: {
    /** Root for per-picker option pages and resolved selections (keys are fixed surface ids). */
    root: "/admin/contentPicker",
  },
  scope: {
    collections: "/admin/scope/collections",
    collectionsNextCursor: "/admin/scope/collectionsNextCursor",
    collectionsPageCursors: "/admin/scope/collectionsPageCursors",
    teams: "/admin/scope/teams",
    teamsNextCursor: "/admin/scope/teamsNextCursor",
    teamsPageCursors: "/admin/scope/teamsPageCursors",
    bindings: "/admin/scope/bindings",
    bindingsNextCursor: "/admin/scope/bindingsNextCursor",
    bindingsPageCursors: "/admin/scope/bindingsPageCursors",
    agentBindings: "/admin/scope/agentBindings",
    agentBindingsNextCursor: "/admin/scope/agentBindingsNextCursor",
    agentBindingsPageCursors: "/admin/scope/agentBindingsPageCursors",
    loading: "/admin/scope/loading",
    error: "/admin/scope/error",
  },
  analytics: {
    events: "/admin/analytics/events",
    /** Opaque continuation cursor from the last events page; `null` means the final page. */
    nextCursor: "/admin/analytics/nextCursor",
    /** Cursor history from the shared CursorPager: `[null]` is page 1, each Next appends its cursor. */
    pageCursors: "/admin/analytics/pageCursors",
    eventsPageIndex: "/admin/analytics/eventsPageIndex",
    summary: "/admin/analytics/summary",
    aggregations: "/admin/analytics/aggregations",
    loading: "/admin/analytics/loading",
    /** The Events scope the summary/aggregations/events currently belong to. */
    eventsScope: "/admin/analytics/eventsScope",
    error: "/admin/analytics/error",
    sessions: "/admin/analytics/sessions",
    sessionsNextCursor: "/admin/analytics/sessionsNextCursor",
    sessionsPageCursors: "/admin/analytics/sessionsPageCursors",
    sessionsPageIndex: "/admin/analytics/sessionsPageIndex",
    sessionsLoading: "/admin/analytics/sessionsLoading",
    sessionsError: "/admin/analytics/sessionsError",
    person: "/admin/analytics/person",
    selectedSession: "/admin/analytics/selectedSession",
    selectedSessionError: "/admin/analytics/selectedSessionError",
    recentPeople: "/admin/analytics/recentPeople",
    recentPeopleLoading: "/admin/analytics/recentPeopleLoading",
    recentPeopleError: "/admin/analytics/recentPeopleError",
    timelineEvents: "/admin/analytics/timelineEvents",
    timelineNextCursor: "/admin/analytics/timelineNextCursor",
    timelinePageIndex: "/admin/analytics/timelinePageIndex",
    timelineLoading: "/admin/analytics/timelineLoading",
    timelineError: "/admin/analytics/timelineError",
  },
  requests: {
    items: "/admin/requests/items",
    nextCursor: "/admin/requests/nextCursor",
    previousCursor: "/admin/requests/previousCursor",
    loading: "/admin/requests/loading",
    error: "/admin/requests/error",
    detail: "/admin/requests/detail",
    detailLoading: "/admin/requests/detailLoading",
    detailError: "/admin/requests/detailError",
    selectedTraceId: "/admin/requests/selectedTraceId",
  },
  errors: {
    issues: "/admin/errors/issues",
    nextCursor: "/admin/errors/nextCursor",
    pageCursors: "/admin/errors/pageCursors",
    loading: "/admin/errors/loading",
    error: "/admin/errors/error",
    selectedIssueId: "/admin/errors/selectedIssueId",
    detail: "/admin/errors/detail",
    detailLoading: "/admin/errors/detailLoading",
    detailError: "/admin/errors/detailError",
    statusLoading: "/admin/errors/statusLoading",
    statusError: "/admin/errors/statusError",
  },
  authSettings: {
    loaded: "/admin/auth/settings/loaded",
    loading: "/admin/auth/settings/loading",
    error: "/admin/auth/settings/error",
  },
  siteLocales: {
    loaded: "/admin/site-locales/loaded",
    loading: "/admin/site-locales/loading",
    error: "/admin/site-locales/error",
    /** The last guided default-locale preview the operator reviewed. */
    preview: "/admin/site-locales/preview",
    /** True after the server refused a confirmation because the previewed snapshot went stale. */
    migrationStale: "/admin/site-locales/migrationStale",
  },
  routingLocales: {
    loaded: "/admin/routing/locales/loaded",
    loading: "/admin/routing/locales/loading",
    error: "/admin/routing/locales/error",
  },
  /** The signed-in caller's account preferences + derived display-language context. */
  userPreferences: {
    loaded: "/admin/user-preferences/loaded",
    loading: "/admin/user-preferences/loading",
    error: "/admin/user-preferences/error",
  },
  /** The platform-wide admin-UI fallback language + seeded packs (platform console, M3). */
  platformLanguage: {
    loaded: "/admin/platform-language/loaded",
    loading: "/admin/platform-language/loading",
    error: "/admin/platform-language/error",
  },
  integrations: {
    llm: {
      loaded: "/admin/integrations/llm/loaded",
      loading: "/admin/integrations/llm/loading",
      error: "/admin/integrations/llm/error",
      /** Structured notice for the last successful mutation (the component maps the kind to its copy). */
      notice: "/admin/integrations/llm/notice",
      /** Last server-side credential test outcome, keyed by the credential it tested. */
      testResult: "/admin/integrations/llm/testResult",
      /** Last read-only provider+key model preview (Add API key flow; cleared by the next preview). */
      modelPreview: "/admin/integrations/llm/modelPreview",
      usage: "/admin/integrations/llm/usage",
      usageLoading: "/admin/integrations/llm/usageLoading",
      usageError: "/admin/integrations/llm/usageError",
      /** Unfiltered org-scope summary for per-key "remaining this month" (never the filtered view). */
      keySummary: "/admin/integrations/llm/keySummary",
      keySummaryError: "/admin/integrations/llm/keySummaryError",
      memberPolicy: "/admin/integrations/llm/memberPolicy",
      memberPolicyLoading: "/admin/integrations/llm/memberPolicy-loading",
      memberPolicyError: "/admin/integrations/llm/memberPolicy-error",
    },
    comms: {
      loaded: "/admin/integrations/comms/loaded",
      loading: "/admin/integrations/comms/loading",
      error: "/admin/integrations/comms/error",
      /** A test send is in flight. */
      testSending: "/admin/integrations/comms/test-sending",
      /** The last test send's truthful outcome (sent/queued/failed), never a credential. */
      testResult: "/admin/integrations/comms/test-result",
    },
    oauth: {
      loaded: "/admin/integrations/oauth/loaded",
      loading: "/admin/integrations/oauth/loading",
      error: "/admin/integrations/oauth/error",
    },
    commsDeliveries: {
      loaded: "/admin/integrations/comms-deliveries/loaded",
      /** Cursor history from the shared CursorPager (`[null]` is page one). */
      cursors: "/admin/integrations/comms-deliveries/cursors",
      loading: "/admin/integrations/comms-deliveries/loading",
      error: "/admin/integrations/comms-deliveries/error",
    },
    commsInbox: {
      loaded: "/admin/integrations/comms-inbox/loaded",
      cursors: "/admin/integrations/comms-inbox/cursors",
      loading: "/admin/integrations/comms-inbox/loading",
      error: "/admin/integrations/comms-inbox/error",
    },
    commsContacts: {
      loaded: "/admin/integrations/comms-contacts/loaded",
      cursors: "/admin/integrations/comms-contacts/cursors",
      loading: "/admin/integrations/comms-contacts/loading",
      error: "/admin/integrations/comms-contacts/error",
      decision: "/admin/integrations/comms-contacts/decision",
      decisionLoading: "/admin/integrations/comms-contacts/decision-loading",
      observe: "/admin/integrations/comms-contacts/observe",
    },
    webhooks: {
      loaded: "/admin/integrations/webhooks/loaded",
      loading: "/admin/integrations/webhooks/loading",
      error: "/admin/integrations/webhooks/error",
      nextCursor: "/admin/integrations/webhooks/nextCursor",
      cursors: "/admin/integrations/webhooks/cursors",
    },
    webhookDeliveries: {
      loaded: "/admin/integrations/webhook-deliveries/loaded",
      loading: "/admin/integrations/webhook-deliveries/loading",
      error: "/admin/integrations/webhook-deliveries/error",
      nextCursor: "/admin/integrations/webhook-deliveries/nextCursor",
      cursors: "/admin/integrations/webhook-deliveries/cursors",
    },
  },
  /** The platform-only LLM console (`/admin/platform/llm`): providers, credentials, policy, org overrides, usage. */
  platformLlm: {
    loaded: "/admin/platform-llm/loaded",
    loading: "/admin/platform-llm/loading",
    error: "/admin/platform-llm/error",
    notice: "/admin/platform-llm/notice",
    testResult: "/admin/platform-llm/testResult",
    /** Last read-only draft-key provider setup preview (Add provider / Add key wizards; never the key). */
    setupPreview: "/admin/platform-llm/setupPreview",
    /** The selected org's override, effective preview and usage (all loaded together by `loadPlatformOrgLlm`). */
    org: "/admin/platform-llm/org",
    orgLoading: "/admin/platform-llm/orgLoading",
    orgError: "/admin/platform-llm/orgError",
    orgUsage: "/admin/platform-llm/orgUsage",
    orgUsageLoading: "/admin/platform-llm/orgUsageLoading",
    orgUsageError: "/admin/platform-llm/orgUsageError",
  },
  agents: {
    registry: "/admin/agents/registry",
    registryNextCursor: "/admin/agents/registryNextCursor",
    /** Cursor history for the registry table: first page is `null`, Next pushes `nextCursor`. */
    registryCursors: "/admin/agents/registryCursors",
    registryLoading: "/admin/agents/registryLoading",
    registryError: "/admin/agents/registryError",
    /** Whether the signed-in (non-admin) user owns at least one registered agent. */
    hasOwnedAgents: "/admin/agents/hasOwnedAgents",
    tasks: "/admin/agents/tasks",
    tasksNextCursor: "/admin/agents/tasksNextCursor",
    /** Cursor history for the tasks table: first page is `null`, Next pushes `nextCursor`. */
    tasksCursors: "/admin/agents/tasksCursors",
    tasksLoading: "/admin/agents/tasksLoading",
    tasksError: "/admin/agents/tasksError",
    loading: "/admin/agents/loading",
    error: "/admin/agents/error",
    mintedToken: "/admin/agents/mintedToken",
    mintedTokenExpiresAt: "/admin/agents/mintedTokenExpiresAt",
  },
  /**
   * The reviewer queue (`/admin/settings/agents/review`): open review requests filtered by the viewer's gate.
   * Separate from `agents` because the panel is its own spec-driven surface and one panel's failure must not blank
   * another.
   */
  agentReview: {
    reviews: "/admin/agent-review/reviews",
    counts: "/admin/agent-review/counts",
    nextCursor: "/admin/agent-review/nextCursor",
    pageCursors: "/admin/agent-review/pageCursors",
    loading: "/admin/agent-review/loading",
    error: "/admin/agent-review/error",
  },
  /** The main dashboard's Start card: authority and the server's start blocker. */
  agentLaunch: {
    authority: "/admin/agent-launch/authority",
    blockCode: "/admin/agent-launch/blockCode",
    serverReason: "/admin/agent-launch/serverReason",
    loading: "/admin/agent-launch/loading",
    error: "/admin/agent-launch/error",
  },
  /** The dedicated `/admin/agents/create` composer: server authority, runnable agent and start hand-off. */
  agentCreate: {
    agentType: "/admin/agent-create/agentType",
    authority: "/admin/agent-create/authority",
    agent: "/admin/agent-create/agent",
    blockCode: "/admin/agent-create/blockCode",
    serverReason: "/admin/agent-create/serverReason",
    loading: "/admin/agent-create/loading",
    error: "/admin/agent-create/error",
    startedRunId: "/admin/agent-create/startedRunId",
    startedRequestReview: "/admin/agent-create/startedRequestReview",
    /** Composer eligibility: effective models, BYOK credential choices, default path, blocked/defaultIssue. */
    eligibility: "/admin/agent-create/eligibility",
    eligibilityError: "/admin/agent-create/eligibilityError",
  },
  /** The `/admin/agents/runs/:runId` workspace: task timeline, effect approvals and grouped draft review. */
  agentRun: {
    runId: "/admin/agent-run/runId",
    task: "/admin/agent-run/task",
    taskError: "/admin/agent-run/taskError",
    approvals: "/admin/agent-run/approvals",
    approvalsError: "/admin/agent-run/approvalsError",
    review: "/admin/agent-run/review",
    reviewError: "/admin/agent-run/reviewError",
    loading: "/admin/agent-run/loading",
    error: "/admin/agent-run/error",
  },
  /** The run-limits tab and the shared agent stop-control reads. */
  agentPolicy: {
    storedPolicies: "/admin/agent-policy/stored-policies",
    killSwitches: "/admin/agent-policy/kill-switches",
    killSwitchesLoading: "/admin/agent-policy/kill-switches-loading",
    killSwitchesError: "/admin/agent-policy/kill-switches-error",
    loading: "/admin/agent-policy/loading",
    error: "/admin/agent-policy/error",
  },
  /** The workflow admin surface: list, generated tab, editor page and run history (identity Option A, S1). */
  workflows: {
    capabilities: "/admin/workflows/capabilities",
    /** One row per workflow (id, display label, versions newest first). */
    workflows: "/admin/workflows/list",
    /** The server's opaque continuation for the current workflow list page. */
    listNextCursor: "/admin/workflows/listNextCursor",
    /** Cursor history for the workflow list: first page is `null`, Next pushes `nextCursor`. */
    listCursors: "/admin/workflows/listCursors",
    /** The workflow the editor page is showing (id-addressed). */
    current: "/admin/workflows/current",
    currentLoading: "/admin/workflows/currentLoading",
    audiences: "/admin/workflows/audiences",
    audienceProblem: "/admin/workflows/audienceProblem",
    loading: "/admin/workflows/loading",
    error: "/admin/workflows/error",
    errorCode: "/admin/workflows/errorCode",
    notice: "/admin/workflows/notice",
    verdict: "/admin/workflows/verdict",
    /** Id of a workflow the create action just made: the new-workflow page navigates to its editor and clears it. */
    createdWorkflowId: "/admin/workflows/createdWorkflowId",
    startedRunId: "/admin/workflows/startedRunId",
    runs: "/admin/workflows/runs",
    runsLoading: "/admin/workflows/runsLoading",
    runsMissing: "/admin/workflows/runsMissing",
    runsError: "/admin/workflows/runsError",
    runDetail: "/admin/workflows/runDetail",
    runDetailLoading: "/admin/workflows/runDetailLoading",
    runDetailError: "/admin/workflows/runDetailError",
    runNotice: "/admin/workflows/runNotice",
    /** AI workflow proposal (DECISION-WORKFLOW-AUTHORING-UX D7): what was proposed, and the last failure. */
    aiProposal: "/admin/workflows/aiProposal",
    aiError: "/admin/workflows/aiError",
    aiLoading: "/admin/workflows/aiLoading",
  },
  loginBranding: {
    loaded: "/admin/auth/login-branding/loaded",
    loading: "/admin/auth/login-branding/loading",
    error: "/admin/auth/login-branding/error",
  },
} as const;

/** Per-document direct share lists — one slot (editor/publisher) for one document. */
export function documentShareStatePath(slot: "editor" | "publisher", documentId: string): string {
  return `/admin/document-share/${slot}/${documentId}`;
}

/** One rich-text asset upload's result, keyed by the request that asked for it. */
export function contentAssetUploadPath(requestId: string): string {
  return `${ADMIN_STATE.content.assetUploads}/${requestId}`;
}

/** One media asset's preview metadata, keyed by the asset id the field holds. */
export function contentAssetPreviewPath(assetId: string): string {
  return `${ADMIN_STATE.content.assetPreviews}/${assetId}`;
}

/** One content picker's option page or resolved selection, keyed by its surface id. */
export function contentPickerStatePath(key: string, part: "options" | "selected"): string {
  return `${ADMIN_STATE.contentPicker.root}/${encodeURIComponent(key)}/${part}`;
}
