import { useActions, useStateValue } from "@json-render/react";
import { audiencesAdminLabels } from "@noname/layout-defaults";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  permissionAccessState,
  routeAccessState,
  useAdminSession,
} from "../../../auth/admin-access";
import { PERMISSIONS } from "../../../auth/team-users";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { useCursorPager } from "../../../components/use-cursor-pager";
import type { CoreActionName } from "../../../core/actions";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import type {
  AudienceBindingPerformance,
  AudienceDefinitionSummary,
  AudienceDefinitionVersion,
  AudienceOperator,
  AudiencePerformanceSummary,
  ExperienceBinding,
  RegisteredActivityType,
} from "../../../data/audiences";
import { listEnabledContentLocales } from "../../../documents/content-entries";
import { type LayoutSummary, listLayoutSummariesPage } from "../../../documents/layout-entries";
import type { CursorPageFetcher } from "../../../lib/pagination";
import {
  type AudienceAuthoringLabels,
  audienceListViewState,
  buildAudienceCondition,
  buildAudienceExpiry,
  buildExperienceBinding,
  canActivateAudienceVersion,
  formatAttributionWindowDays,
  isRegisteredPredicate,
} from "../../audience-authoring";
import { AdminWriteScope } from "../shared/AdminWriteScope";
import { PagerButtons } from "../shared/PagerButtons";
import { previewStorefrontUrl } from "./preview-url";

type AudiencesLabels = AudienceAuthoringLabels & {
  title: string;
  description: string | null;
  loadingLabel: string;
  emptyLabel: string;
  forbiddenLabel: string;
  previousLabel: string;
  nextLabel: string;
  createTitle: string;
  keyLabel: string;
  keyPlaceholder: string;
  createLabel: string;
  createPendingLabel: string;
  ruleTitle: string;
  activityLabel: string;
  fieldLabel: string;
  operatorLabel: string;
  valueLabel: string;
  valuePlaceholder: string;
  actionLabel: string;
  assignLabel: string;
  removeLabel: string;
  expiryDaysLabel: string;
  saveDraftLabel: string;
  savePendingLabel: string;
  validateLabel: string;
  activateLabel: string;
  archiveLabel: string;
  previewStorefrontLabel: string;
  previewStorefrontHint: string;
  bindingsTitle: string;
  pageKeyLabel: string;
  localeLabel: string;
  layoutLabel: string;
  goalEventLabel: string;
  windowDaysLabel: string;
  addBindingLabel: string;
  observationalNotice: string;
  metricsTitle: string;
  servedLabel: string;
  renderedLabel: string;
  exposedAccountsLabel: string;
  outcomesLabel: string;
  outcomeRateLabel: string;
  keyInvalidMessage: string;
  selectAudienceLabel: string;
  activeVersionLabel: string;
  ruleDescription: string;
  valueInPlaceholder: string;
  versionsTitleTemplate: string;
  versionLabelTemplate: string;
  activationNoBackfillMessage: string;
  noRuleVersionsMessage: string;
  bindingsDescription: string;
  pageKeyPlaceholder: string;
  localePlaceholder: string;
  localeAllOptionLabel?: string;
  localeOptionsLoadingLabel?: string;
  localeOptionsErrorLabel?: string;
  localeOptionsEmptyLabel?: string;
  noLayoutVariantsMessage: string;
  noGoalEventsMessage: string;
  allLocalesLabel: string;
  bindingGoalLabel: string;
  daysUnitLabel: string;
  noBindingsMessage: string;
  newBindingTargetTemplate: string;
  bindingColumnHeader: string;
  audienceVersionLabel: string;
  unknownVersionLabel: string;
  suppressedLabel: string;
  suppressedBelowSampleTemplate: string;
  registeredConditionTermsTemplate: string;
  archiveConfirmMessage: string;
  chooseAudienceActivityMessage: string;
  chooseBindingTargetMessage: string;
  metricsSuppressionNoticeTemplate: string;
  noMetricsMessage: string;
  operatorEqualsLabel: string;
  operatorNotEqualsLabel: string;
  operatorInLabel: string;
  operatorGtLabel: string;
  operatorGteLabel: string;
  operatorLtLabel: string;
  operatorLteLabel: string;
  operatorExistsLabel: string;
  layoutSearchPlaceholder: string;
  layoutSearchLabel: string;
  layoutSearchActionLabel: string;
  layoutSelectPlaceholder: string;
  layoutOptionsLoadingLabel: string;
  layoutOptionsErrorLabel: string;
  layoutNoMatchesLabel: string;
};

type ActionResult = Promise<boolean>;
type RunAction = (action: CoreActionName, params?: Record<string, unknown>) => ActionResult;

const OPERATORS: AudienceOperator[] = [
  "equals",
  "notEquals",
  "in",
  "gt",
  "gte",
  "lt",
  "lte",
  "exists",
];
function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function operatorLabel(labels: AudiencesLabels, operator: AudienceOperator): string {
  switch (operator) {
    case "equals":
      return labels.operatorEqualsLabel;
    case "notEquals":
      return labels.operatorNotEqualsLabel;
    case "in":
      return labels.operatorInLabel;
    case "gt":
      return labels.operatorGtLabel;
    case "gte":
      return labels.operatorGteLabel;
    case "lt":
      return labels.operatorLtLabel;
    case "lte":
      return labels.operatorLteLabel;
    case "exists":
      return labels.operatorExistsLabel;
  }
}

function activityId(activity: RegisteredActivityType): string {
  return `${activity.type}@${activity.version}`;
}

function findActivity(
  types: RegisteredActivityType[],
  id: string,
): RegisteredActivityType | undefined {
  return types.find((activity) => activityId(activity) === id);
}

function aggregateRate(rate: number | null, labels: AudiencesLabels): string {
  return rate === null ? labels.suppressedLabel : `${(rate * 100).toFixed(1)}%`;
}

function aggregateCount(
  count: number | null,
  minimumSampleSize: number,
  sampleStatus: AudienceBindingPerformance["sampleStatus"],
  labels: AudiencesLabels,
): string {
  if (count !== null) return count.toLocaleString();
  return sampleStatus === "insufficient_exposed_accounts"
    ? labels.suppressedLabel
    : filled(labels.suppressedBelowSampleTemplate, { min: minimumSampleSize });
}

/**
 * The body receives the **wrapper's single** session read (`canViewAnalytics`). Reading the session again here doubled
 * the request per mount and let the two affordances disagree; the write state itself is applied by `AdminWriteScope`.
 */
type AudiencesAdminBodyProps = Readonly<ComponentCtx<AudiencesLabels>> & {
  canViewAnalytics: boolean;
};

function AudienceBindingsLoader({ audienceKey }: { audienceKey: string }) {
  const params = useMemo(() => ({ audienceKey }), [audienceKey]);
  useMountAction("loadAudienceBindings", params);
  return null;
}

function AudiencePerformanceLoader({ audienceKey }: { audienceKey: string }) {
  const params = useMemo(() => ({ audienceKey }), [audienceKey]);
  useMountAction("loadAudiencePerformance", params);
  return null;
}

/** Fetch only the selected definition's version page; the definition list never embeds history. */
function AudienceVersionsLoader({ audienceKey }: { audienceKey: string }) {
  const params = useMemo(() => ({ audienceKey }), [audienceKey]);
  useMountAction("loadAudienceVersions", params);
  return null;
}

function AudiencesAdminBody({ props, canViewAnalytics }: AudiencesAdminBodyProps) {
  const labels = props;
  const { execute } = useActions();
  const definitions =
    (useStateValue(ADMIN_STATE.audiences.definitions) as AudienceDefinitionSummary[] | undefined) ??
    [];
  const activityTypesValue = useStateValue(ADMIN_STATE.audiences.activityTypes) as
    RegisteredActivityType[] | undefined;
  const activityTypes = useMemo(() => activityTypesValue ?? [], [activityTypesValue]);
  const bindings =
    (useStateValue(ADMIN_STATE.audiences.bindings) as ExperienceBinding[] | undefined) ?? [];
  const performance = useStateValue(ADMIN_STATE.audiences.performance) as
    AudiencePerformanceSummary | null | undefined;
  const loading = (useStateValue(ADMIN_STATE.audiences.loading) as boolean | undefined) ?? true;
  const nextCursor = useStateValue(ADMIN_STATE.audiences.nextCursor) as string | null | undefined;
  const pageCursors = useStateValue(ADMIN_STATE.audiences.pageCursors) as
    Array<string | null> | undefined;
  const hasPreviousPage = (pageCursors?.length ?? 1) > 1;
  const loadError = useStateValue(ADMIN_STATE.audiences.error) as string | null | undefined;
  const validation = useStateValue(ADMIN_STATE.audiences.validation) as
    { valid: boolean; audienceKey?: string; version?: number } | null | undefined;

  const [selectedKey, setSelectedKey] = useState("");
  const [newKey, setNewKey] = useState("");
  const [activityChoice, setActivityChoice] = useState("");
  const [field, setField] = useState("");
  const [operator, setOperator] = useState<AudienceOperator>("equals");
  const [conditionValue, setConditionValue] = useState("");
  const [ruleAction, setRuleAction] = useState<"assign" | "remove">("assign");
  const [expiryDays, setExpiryDays] = useState("30");
  const [pending, setPending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const selectedDefinition = definitions.find((definition) => definition.key === selectedKey);
  const selectedActivity = findActivity(activityTypes, activityChoice);
  const activityFields = selectedActivity ? Object.keys(selectedActivity.fields).sort() : [];
  const selectedField = selectedActivity?.fields[field];
  const allowedOperators = useMemo(
    () => OPERATORS.filter((candidate) => selectedField?.operators.includes(candidate)),
    [selectedField],
  );
  const activeVersion = selectedDefinition?.activeVersion ?? null;
  const goalCandidates = activityTypes;
  const currentError = localError ?? loadError ?? null;

  useEffect(() => {
    const firstActivity = activityTypes[0];
    if (!activityChoice && firstActivity) setActivityChoice(activityId(firstActivity));
  }, [activityChoice, activityTypes]);

  useEffect(() => {
    if (selectedActivity && !selectedActivity.fields[field])
      setField(Object.keys(selectedActivity.fields).sort()[0] ?? "");
  }, [field, selectedActivity]);

  useEffect(() => {
    if (selectedField && !selectedField.operators.includes(operator))
      setOperator(selectedField.operators[0] ?? "equals");
  }, [operator, selectedField]);

  async function runAction(
    action: CoreActionName,
    params?: Record<string, unknown>,
  ): Promise<boolean> {
    setPending(true);
    setLocalError(null);
    try {
      await execute(params ? { action, params } : { action });
      return true;
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setPending(false);
    }
  }

  async function handleCreateAudience(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = newKey.trim();
    if (!/^[a-z][a-z0-9_-]{1,63}$/.test(key)) {
      setLocalError(labels.keyInvalidMessage);
      return;
    }
    const created = await runAction("createAudience", { key });
    if (created) {
      setSelectedKey(key);
      setNewKey("");
    }
  }

  async function handleCreateVersion(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      if (!selectedDefinition || !selectedActivity)
        throw new Error(labels.chooseAudienceActivityMessage);
      const condition = buildAudienceCondition(
        {
          activity: selectedActivity,
          field,
          operator,
          value: conditionValue,
        },
        labels,
      );
      const expiry = buildAudienceExpiry(Number(expiryDays), labels);
      await runAction("createAudienceVersion", {
        audienceKey: selectedDefinition.key,
        activityType: selectedActivity.type,
        activityVersion: selectedActivity.version,
        condition,
        action: ruleAction,
        expiry,
      });
      setConditionValue("");
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="space-y-6">
      {selectedKey ? <AudienceBindingsLoader audienceKey={selectedKey} /> : null}
      {selectedKey &&
      canViewAnalytics &&
      bindings.some((binding) => binding.status === "active") ? (
        <AudiencePerformanceLoader audienceKey={selectedKey} />
      ) : null}
      {currentError ? (
        <Alert variant="destructive">
          <AlertDescription>{currentError}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardContent className="space-y-5 p-6">
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={loading || !hasPreviousPage}
              onClick={() => void execute({ action: "previousAudienceDefinitionsPage" })}
            >
              {labels.previousLabel}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={loading || !nextCursor}
              onClick={() => void execute({ action: "nextAudienceDefinitionsPage" })}
            >
              {labels.nextLabel}
            </Button>
          </div>
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => void handleCreateAudience(event)}
          >
            <div className="min-w-56 flex-1 space-y-1">
              <label className="text-sm font-medium" htmlFor="audience-key">
                {labels.keyLabel}
              </label>
              <Input
                id="audience-key"
                value={newKey}
                placeholder={labels.keyPlaceholder}
                onChange={(event) => setNewKey(event.target.value)}
              />
            </div>
            <Button type="submit" disabled={pending || !newKey.trim()}>
              {pending ? labels.createPendingLabel : labels.createLabel}
            </Button>
          </form>

          {audienceListViewState(loading, definitions.length) === "loading" ? (
            <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
          ) : audienceListViewState(loading, definitions.length) === "empty" ? (
            <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
              {labels.emptyLabel}
            </p>
          ) : (
            <div className="space-y-3">
              <label className="block space-y-1 text-sm font-medium">
                <span>{labels.createTitle}</span>
                <select
                  className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                  value={selectedKey}
                  onChange={(event) => setSelectedKey(event.target.value)}
                >
                  <option value="">{labels.selectAudienceLabel}</option>
                  {definitions.map((definition) => (
                    <option key={definition.key} value={definition.key}>
                      {definition.key} · {definition.status}
                    </option>
                  ))}
                </select>
              </label>
              {selectedDefinition ? (
                <AudienceDefinitionPanel
                  labels={labels}
                  definition={selectedDefinition}
                  activityTypes={activityTypes}
                  bindings={bindings}
                  activeVersion={activeVersion}
                  validation={validation?.audienceKey === selectedKey ? validation : null}
                  canViewAnalytics={canViewAnalytics === true}
                  performance={performance ?? null}
                  pending={pending}
                  activityChoice={activityChoice}
                  setActivityChoice={setActivityChoice}
                  selectedActivity={selectedActivity}
                  activityFields={activityFields}
                  field={field}
                  setField={setField}
                  operator={operator}
                  setOperator={setOperator}
                  allowedOperators={allowedOperators}
                  conditionValue={conditionValue}
                  setConditionValue={setConditionValue}
                  ruleAction={ruleAction}
                  setRuleAction={setRuleAction}
                  expiryDays={expiryDays}
                  setExpiryDays={setExpiryDays}
                  goalCandidates={goalCandidates}
                  runAction={runAction}
                  onCreateVersion={handleCreateVersion}
                />
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

type AudienceLayoutQuery = { q?: string };

/**
 * Published-layout picker for experience bindings. It is a standard cursor pager over the server
 * page (search + explicit Previous/Next); visited rows are cached so the selected variant stays
 * selectable and submittable after paging or searching away from it.
 */
function AudienceBindingForm({
  labels,
  definition,
  goalCandidates,
  pending,
  runAction,
}: {
  labels: AudiencesLabels;
  definition: AudienceDefinitionSummary;
  goalCandidates: RegisteredActivityType[];
  pending: boolean;
  runAction: RunAction;
}) {
  const [pageKey, setPageKey] = useState("/");
  const [locale, setLocale] = useState("");
  const [enabledLocales, setEnabledLocales] = useState<string[] | null>(null);
  const [localeLoadError, setLocaleLoadError] = useState<string | null>(null);
  const [layoutChoice, setLayoutChoice] = useState("");
  const [goalEvent, setGoalEvent] = useState("");
  const [attributionDays, setAttributionDays] = useState("30");
  const [formError, setFormError] = useState<string | null>(null);
  const [seenLayouts, setSeenLayouts] = useState<ReadonlyMap<string, LayoutSummary>>(
    () => new Map(),
  );
  const [draft, setDraft] = useState("");
  const [q, setQ] = useState("");
  const query = useMemo<AudienceLayoutQuery>(() => (q ? { q } : {}), [q]);
  const fetchPage = useMemo<CursorPageFetcher<LayoutSummary, AudienceLayoutQuery>>(
    () =>
      ({ query: pageQuery, cursor, limit, signal }) =>
        listLayoutSummariesPage(
          {
            status: "published",
            ...(pageQuery.q ? { q: pageQuery.q } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(cursor !== null ? { cursor } : {}),
          },
          { signal },
        ),
    [],
  );
  const { pager, state } = useCursorPager<LayoutSummary, AudienceLayoutQuery>({
    query,
    limit: 25,
    fetchPage,
  });

  // Match the tenant's enabled site locales, the same allowlist the route editor uses for its
  // locale selector. "All locales" is the absent value because the locale is optional.
  useEffect(() => {
    let cancelled = false;
    setLocaleLoadError(null);
    void listEnabledContentLocales()
      .then(({ locales }) => {
        if (!cancelled) setEnabledLocales(locales);
      })
      .catch((error) => {
        if (cancelled) return;
        setEnabledLocales([]);
        setLocaleLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const rememberLayouts = useCallback((layouts: readonly LayoutSummary[]) => {
    setSeenLayouts((previous) => {
      let changed = false;
      const next = new Map(previous);
      for (const layout of layouts) {
        const key = `${layout.id}@${layout.segment}`;
        if (!next.has(key)) {
          next.set(key, layout);
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, []);
  useEffect(() => {
    if (state.items.length > 0) rememberLayouts(state.items);
  }, [state.items, rememberLayouts]);

  const firstLayout = state.items[0];
  useEffect(() => {
    if (!layoutChoice && firstLayout) {
      setLayoutChoice(`${firstLayout.id}@${firstLayout.segment}`);
    }
  }, [layoutChoice, firstLayout]);

  const firstGoal = goalCandidates[0];
  useEffect(() => {
    if (!goalEvent && firstGoal) setGoalEvent(firstGoal.type);
  }, [goalEvent, firstGoal]);

  const layoutVariant = layoutChoice ? seenLayouts.get(layoutChoice) : undefined;
  const layoutOptions = useMemo(() => {
    const rows = [...state.items];
    if (
      layoutChoice &&
      layoutVariant &&
      !rows.some((layout) => `${layout.id}@${layout.segment}` === layoutChoice)
    ) {
      rows.push(layoutVariant);
    }
    return rows;
  }, [state.items, layoutChoice, layoutVariant]);

  const search = () => {
    const next = draft.trim();
    if (next === q) {
      void pager.loadFirst();
      return;
    }
    setQ(next);
  };

  const localeAllOptionLabel =
    labels.localeAllOptionLabel ?? audiencesAdminLabels.localeAllOptionLabel;
  const localeOptionsLoadingLabel =
    labels.localeOptionsLoadingLabel ?? audiencesAdminLabels.localeOptionsLoadingLabel;
  const localeOptionsErrorLabel =
    labels.localeOptionsErrorLabel ?? audiencesAdminLabels.localeOptionsErrorLabel;
  const localeOptionsEmptyLabel =
    labels.localeOptionsEmptyLabel ?? audiencesAdminLabels.localeOptionsEmptyLabel;

  async function handleCreateBinding(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    try {
      if (!layoutVariant) throw new Error(labels.chooseBindingTargetMessage);
      const input = buildExperienceBinding(
        {
          pageKey,
          locale,
          schemaId: layoutVariant.id,
          variantId: layoutVariant.segment,
          goalEvent,
          attributionDays: Number(attributionDays),
          approvedGoalEvents: goalCandidates.map((activity) => activity.type),
        },
        labels,
      );
      await runAction("createAudienceBinding", { audienceKey: definition.key, input });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <>
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(event) => void handleCreateBinding(event)}
      >
        <Field label={labels.pageKeyLabel}>
          <Input
            value={pageKey}
            onChange={(event) => setPageKey(event.target.value)}
            placeholder={labels.pageKeyPlaceholder}
          />
        </Field>
        <Field label={labels.localeLabel}>
          <div className="flex flex-col gap-1.5">
            <select
              aria-label={labels.localeLabel}
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              value={locale}
              disabled={enabledLocales === null || localeLoadError !== null}
              onChange={(event) => setLocale(event.target.value)}
            >
              <option value="">{localeAllOptionLabel}</option>
              {(enabledLocales ?? []).map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </select>
            {enabledLocales === null ? (
              <span className="text-xs text-muted-foreground" role="status">
                {localeOptionsLoadingLabel}
              </span>
            ) : null}
            {localeLoadError ? (
              <span className="text-xs text-destructive" role="alert">
                {localeOptionsErrorLabel}
              </span>
            ) : null}
            {enabledLocales !== null && !localeLoadError && enabledLocales.length === 0 ? (
              <span className="text-xs text-muted-foreground">{localeOptionsEmptyLabel}</span>
            ) : null}
          </div>
        </Field>
        <Field label={labels.layoutLabel}>
          <div className="flex flex-col gap-1.5">
            <div className="flex gap-2">
              <Input
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={labels.layoutSearchPlaceholder}
                aria-label={labels.layoutSearchLabel}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    search();
                  }
                }}
              />
              <Button type="button" variant="outline" onClick={search}>
                {labels.layoutSearchActionLabel}
              </Button>
            </div>
            <select
              aria-label={labels.layoutLabel}
              className="h-10 w-full rounded-md border bg-background px-3 text-sm"
              value={layoutChoice}
              onChange={(event) => setLayoutChoice(event.target.value)}
            >
              <option value="">{labels.layoutSelectPlaceholder}</option>
              {layoutOptions.map((layout) => (
                <option key={layout.id} value={`${layout.id}@${layout.segment}`}>
                  {layout.templateName} · {layout.segment}
                </option>
              ))}
            </select>
            {state.previousCursors.length > 0 || state.nextCursor !== null ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={state.loading || state.previousCursors.length === 0}
                  onClick={() => void pager.previous()}
                >
                  {labels.previousLabel}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={state.loading || state.nextCursor === null}
                  onClick={() => void pager.next()}
                >
                  {labels.nextLabel}
                </Button>
              </div>
            ) : null}
            {state.loading ? (
              <span className="text-xs text-muted-foreground">
                {labels.layoutOptionsLoadingLabel}
              </span>
            ) : null}
            {state.error ? (
              <span className="text-xs text-muted-foreground" role="status">
                {labels.layoutOptionsErrorLabel}
              </span>
            ) : null}
            {!state.loading && !state.error && state.items.length === 0 && q ? (
              <span className="text-xs text-muted-foreground">{labels.layoutNoMatchesLabel}</span>
            ) : null}
            {!state.loading && !state.error && state.items.length === 0 && !q ? (
              <span className="text-xs text-muted-foreground">
                {labels.noLayoutVariantsMessage}
              </span>
            ) : null}
          </div>
        </Field>
        <Field label={labels.goalEventLabel}>
          <select
            className="h-10 w-full rounded-md border bg-background px-3 text-sm"
            value={goalEvent}
            onChange={(event) => setGoalEvent(event.target.value)}
          >
            {goalCandidates.map((activity) => (
              <option key={activityId(activity)} value={activity.type}>
                {activity.type} · v{activity.version}
              </option>
            ))}
          </select>
          {!goalCandidates.length ? (
            <span className="text-xs text-muted-foreground">{labels.noGoalEventsMessage}</span>
          ) : null}
        </Field>
        <Field label={labels.windowDaysLabel}>
          <Input
            type="number"
            min="1"
            max="30"
            step="any"
            value={attributionDays}
            onChange={(event) => setAttributionDays(event.target.value)}
          />
        </Field>
        {formError ? (
          <p role="alert" className="text-sm text-destructive md:col-span-2">
            {formError}
          </p>
        ) : null}
        <div className="md:col-span-2">
          <Button type="submit" disabled={pending || !layoutVariant || !goalEvent}>
            {labels.addBindingLabel}
          </Button>
        </div>
      </form>
      {layoutVariant ? (
        <p className="text-xs text-muted-foreground">
          {filled(labels.newBindingTargetTemplate, {
            target: layoutVariant.templateName,
            status: layoutVariant.status,
          })}
        </p>
      ) : null}
    </>
  );
}

type DefinitionPanelProps = {
  labels: AudiencesLabels;
  definition: AudienceDefinitionSummary;
  activityTypes: RegisteredActivityType[];
  bindings: ExperienceBinding[];
  activeVersion: number | null;
  validation: { valid: boolean; version?: number } | null;
  canViewAnalytics: boolean;
  performance: AudiencePerformanceSummary | null;
  pending: boolean;
  activityChoice: string;
  setActivityChoice: (value: string) => void;
  selectedActivity: RegisteredActivityType | undefined;
  activityFields: string[];
  field: string;
  setField: (value: string) => void;
  operator: AudienceOperator;
  setOperator: (value: AudienceOperator) => void;
  allowedOperators: AudienceOperator[];
  conditionValue: string;
  setConditionValue: (value: string) => void;
  ruleAction: "assign" | "remove";
  setRuleAction: (value: "assign" | "remove") => void;
  expiryDays: string;
  setExpiryDays: (value: string) => void;
  goalCandidates: RegisteredActivityType[];
  runAction: RunAction;
  onCreateVersion: (event: React.FormEvent<HTMLFormElement>) => void;
};

function AudienceDefinitionPanel(props: DefinitionPanelProps) {
  const { labels, definition, pending } = props;
  const { execute } = useActions();
  const versionsAudienceKey = useStateValue(ADMIN_STATE.audiences.versionsAudienceKey) as
    string | undefined;
  const pageVersions =
    (useStateValue(ADMIN_STATE.audiences.versions) as AudienceDefinitionVersion[] | undefined) ??
    [];
  const versionsLoading =
    (useStateValue(ADMIN_STATE.audiences.versionsLoading) as boolean | undefined) ?? false;
  const versionsError = useStateValue(ADMIN_STATE.audiences.versionsError) as
    string | null | undefined;
  const versionsNextCursor = useStateValue(ADMIN_STATE.audiences.versionsNextCursor) as
    string | null | undefined;
  const versionsPageCursors = useStateValue(ADMIN_STATE.audiences.versionsPageCursors) as
    Array<string | null> | undefined;
  const versionsReady = versionsAudienceKey === definition.key;
  const versions = versionsReady ? pageVersions : [];
  const drafts = [...versions].sort((a, b) => b.version - a.version);
  const hasPreviousVersions = (versionsPageCursors?.length ?? 1) > 1;
  const activeBinding = props.bindings.find((binding) => binding.status === "active");
  const showMetrics = props.canViewAnalytics && activeBinding && props.performance;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Badge variant={definition.status === "active" ? "default" : "secondary"}>
            {definition.status}
          </Badge>
          {props.activeVersion ? (
            <span className="text-sm text-muted-foreground">
              {labels.activeVersionLabel} {props.activeVersion}
            </span>
          ) : null}
        </div>
        {definition.status !== "archived" ? (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              title={labels.previewStorefrontHint}
              onClick={() => {
                window.open(previewStorefrontUrl(definition.key), "_blank", "noopener");
              }}
            >
              {labels.previewStorefrontLabel}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                if (window.confirm(labels.archiveConfirmMessage))
                  void props.runAction("archiveAudience", { audienceKey: definition.key });
              }}
            >
              {labels.archiveLabel}
            </Button>
          </div>
        ) : null}
      </div>

      {definition.status !== "archived" ? (
        <Card>
          <CardHeader>
            <CardTitle>{labels.ruleTitle}</CardTitle>
            <CardDescription>{labels.ruleDescription}</CardDescription>
          </CardHeader>
          <CardContent>
            <form className="grid gap-4 md:grid-cols-2" onSubmit={props.onCreateVersion}>
              <Field label={labels.activityLabel}>
                <select
                  className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                  value={props.activityChoice}
                  onChange={(event) => props.setActivityChoice(event.target.value)}
                >
                  {props.activityTypes.map((activity) => (
                    <option key={activityId(activity)} value={activityId(activity)}>
                      {activity.type} · v{activity.version}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={labels.fieldLabel}>
                <select
                  className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                  value={props.field}
                  onChange={(event) => props.setField(event.target.value)}
                >
                  {props.activityFields.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={labels.operatorLabel}>
                <select
                  className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                  value={props.operator}
                  onChange={(event) => props.setOperator(event.target.value as AudienceOperator)}
                >
                  {props.allowedOperators.map((item) => (
                    <option key={item} value={item}>
                      {operatorLabel(labels, item)}
                    </option>
                  ))}
                </select>
              </Field>
              {props.operator !== "exists" ? (
                <Field label={labels.valueLabel}>
                  <Input
                    value={props.conditionValue}
                    placeholder={
                      props.operator === "in" ? labels.valueInPlaceholder : labels.valuePlaceholder
                    }
                    onChange={(event) => props.setConditionValue(event.target.value)}
                  />
                </Field>
              ) : null}
              <Field label={labels.actionLabel}>
                <select
                  className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                  value={props.ruleAction}
                  onChange={(event) =>
                    props.setRuleAction(event.target.value as "assign" | "remove")
                  }
                >
                  <option value="assign">{labels.assignLabel}</option>
                  <option value="remove">{labels.removeLabel}</option>
                </select>
              </Field>
              <Field label={labels.expiryDaysLabel}>
                <Input
                  type="number"
                  min="1"
                  max="3650"
                  value={props.expiryDays}
                  onChange={(event) => props.setExpiryDays(event.target.value)}
                />
              </Field>
              <div className="md:col-span-2">
                <Button
                  type="submit"
                  disabled={
                    pending ||
                    !props.selectedActivity ||
                    !props.field ||
                    !isRegisteredPredicate(props.selectedActivity, props.field, props.operator)
                  }
                >
                  {pending ? labels.savePendingLabel : labels.saveDraftLabel}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{filled(labels.versionsTitleTemplate, { title: labels.title })}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <AudienceVersionsLoader audienceKey={definition.key} />
          {versionsReady && versionsError ? (
            <Alert variant="destructive">
              <AlertDescription>{versionsError}</AlertDescription>
            </Alert>
          ) : null}
          {!versionsReady || (versionsLoading && drafts.length === 0) ? (
            <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
          ) : drafts.length ? (
            <ul className="divide-y rounded-md border">
              {drafts.map((version) => {
                const isValidated =
                  props.validation?.valid === true && props.validation.version === version.version;
                const isCurrent = version.version === props.activeVersion;
                return (
                  <li key={version.version} className="space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-medium">
                          {filled(labels.versionLabelTemplate, { version: version.version })}
                        </span>{" "}
                        <Badge variant={version.status === "active" ? "default" : "secondary"}>
                          {version.status}
                        </Badge>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {version.activityType} v{version.activityVersion} · {version.action} ·{" "}
                          {conditionSummary(version.condition, labels)}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        {version.status === "draft" ? (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={pending}
                            onClick={() =>
                              void props.runAction("validateAudienceVersion", {
                                audienceKey: definition.key,
                                version: version.version,
                              })
                            }
                          >
                            {labels.validateLabel}
                          </Button>
                        ) : null}
                        {canActivateAudienceVersion(version.status, isValidated) ? (
                          <Button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              void props.runAction("activateAudienceVersion", {
                                audienceKey: definition.key,
                                version: version.version,
                              })
                            }
                          >
                            {labels.activateLabel}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {isCurrent ? (
                      <p className="text-xs text-muted-foreground">
                        {labels.activationNoBackfillMessage}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{labels.noRuleVersionsMessage}</p>
          )}
          {versionsLoading && drafts.length > 0 ? (
            <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>
          ) : null}
          {versionsReady && (hasPreviousVersions || versionsNextCursor) ? (
            <PagerButtons
              previousLabel={labels.previousLabel}
              nextLabel={labels.nextLabel}
              previousDisabled={pending || versionsLoading || !hasPreviousVersions}
              nextDisabled={pending || versionsLoading || !versionsNextCursor}
              onPrevious={() => void execute({ action: "previousAudienceVersionsPage" })}
              onNext={() => void execute({ action: "nextAudienceVersionsPage" })}
            />
          ) : null}
        </CardContent>
      </Card>

      {definition.status !== "archived" ? (
        <Card>
          <CardHeader>
            <CardTitle>{labels.bindingsTitle}</CardTitle>
            <CardDescription>{labels.bindingsDescription}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <AudienceBindingForm
              labels={labels}
              definition={definition}
              goalCandidates={props.goalCandidates}
              pending={pending}
              runAction={props.runAction}
            />
            {props.bindings.length ? (
              <ul className="divide-y rounded-md border">
                {[...props.bindings]
                  .sort((a, b) => b.version - a.version)
                  .map((binding) => (
                    <li
                      key={binding.id}
                      className="flex flex-wrap items-center justify-between gap-3 p-4"
                    >
                      <div>
                        <p className="font-medium">
                          v{binding.version} · {binding.pageKey}
                          {binding.locale ? ` · ${binding.locale}` : ` · ${labels.allLocalesLabel}`}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {binding.schemaId} / {binding.variantId} · {labels.bindingGoalLabel}:{" "}
                          {binding.goalEvent} ·{" "}
                          {formatAttributionWindowDays(binding.attributionWindowDays)}{" "}
                          {labels.daysUnitLabel}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={binding.status === "active" ? "default" : "secondary"}>
                          {binding.status}
                        </Badge>
                        {binding.status === "draft" ? (
                          <Button
                            type="button"
                            disabled={pending}
                            onClick={() =>
                              void props.runAction("activateAudienceBinding", {
                                audienceKey: definition.key,
                                version: binding.version,
                              })
                            }
                          >
                            {labels.activateLabel}
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">{labels.noBindingsMessage}</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {showMetrics ? (
        <Card>
          <CardHeader>
            <CardTitle>{labels.metricsTitle}</CardTitle>
            <CardDescription>{labels.observationalNotice}</CardDescription>
            <p className="text-xs text-muted-foreground">
              {filled(labels.metricsSuppressionNoticeTemplate, {
                min: props.performance!.minimumSampleSize,
              })}
            </p>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {props.performance!.bindings.length ? (
              <table className="w-full min-w-[56rem] border-collapse text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="px-3 py-2 font-medium">{labels.bindingColumnHeader}</th>
                    <th className="px-3 py-2 font-medium">{labels.servedLabel}</th>
                    <th className="px-3 py-2 font-medium">{labels.renderedLabel}</th>
                    <th className="px-3 py-2 font-medium">{labels.exposedAccountsLabel}</th>
                    <th className="px-3 py-2 font-medium">{labels.outcomesLabel}</th>
                    <th className="px-3 py-2 font-medium">{labels.outcomeRateLabel}</th>
                  </tr>
                </thead>
                <tbody>
                  {props.performance!.bindings.map((binding) => (
                    <tr
                      key={`${binding.bindingId}:${binding.bindingVersion}:${binding.audienceDefinitionVersion}`}
                      className="border-b last:border-0"
                    >
                      <th className="px-3 py-2 text-left font-medium">
                        {binding.bindingId} · v{binding.bindingVersion} ·{" "}
                        {labels.audienceVersionLabel}
                        {binding.audienceDefinitionVersion ?? labels.unknownVersionLabel}
                      </th>
                      <td className="px-3 py-2">
                        {aggregateCount(
                          binding.servedDecisionCount,
                          props.performance!.minimumSampleSize,
                          binding.sampleStatus,
                          labels,
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {aggregateCount(
                          binding.renderedDecisionCount,
                          props.performance!.minimumSampleSize,
                          binding.sampleStatus,
                          labels,
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {aggregateCount(
                          binding.exposedAccountCount,
                          props.performance!.minimumSampleSize,
                          binding.sampleStatus,
                          labels,
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {aggregateCount(
                          binding.outcomeAccountCount,
                          props.performance!.minimumSampleSize,
                          binding.sampleStatus,
                          labels,
                        )}
                      </td>
                      <td className="px-3 py-2">{aggregateRate(binding.outcomeRate, labels)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-sm text-muted-foreground">{labels.noMetricsMessage}</p>
            )}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the authoring surface
 * (ADMIN-ACCESS §5.1). One session read feeds both affordances: editing (`tenant:manage`) and the aggregate metrics
 * (`analytics:view`). When the read fails, the shared "We couldn't check your access." notice replaces the quietly
 * hidden metrics instead of a role message.
 */
export function AudiencesAdmin(props: Readonly<ComponentCtx<AudiencesLabels>>) {
  const { loading, session, retry } = useAdminSession();
  const state = routeAccessState("audiences", loading, session);
  const canViewAnalytics =
    permissionAccessState(loading, session, PERMISSIONS.ANALYTICS_VIEW) === "allowed";
  return (
    <AdminWriteScope state={state} onRetry={retry}>
      <AudiencesAdminBody {...props} canViewAnalytics={canViewAnalytics} />
    </AdminWriteScope>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: each Field wraps its native input or select child.
    <label className="space-y-1 text-sm font-medium">
      {label}
      {children}
    </label>
  );
}

function conditionSummary(
  condition: AudienceDefinitionVersion["condition"],
  labels: AudiencesLabels,
): string {
  if ("field" in condition)
    return `${condition.field} ${condition.operator}${condition.value === undefined ? "" : ` ${JSON.stringify(condition.value)}`}`;
  return filled(labels.registeredConditionTermsTemplate, {
    count: "all" in condition ? condition.all.length : condition.any.length,
  });
}
