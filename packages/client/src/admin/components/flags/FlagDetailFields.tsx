import { type ReactNode, useState } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type { CatalogSubmit } from "../../../core/use-catalog-submit";
import type { FlagRow } from "../../../data/flags";
import { fillLabelTemplate } from "../../../lib/label-template";
import type { FeatureFlagsAdminLabels } from "./flags-labels";
import {
  FLAG_CONDITION_TYPES,
  PROPERTY_OPERATORS,
  buildFlagUpdate,
  draftFromFlag,
  newConditionDraft,
  newRuleDraft,
  nextRulePriority,
  type FlagConditionDraft,
  type FlagConditionType,
  type FlagDraft,
  type FlagDraftError,
  type FlagRuleDraft,
  type FlagValueDraft,
  type PropertyOperator,
} from "./flags-model";

const FIELD_CLASS =
  "flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50";

function draftErrorMessage(labels: FeatureFlagsAdminLabels, error: FlagDraftError): string {
  switch (error) {
    case "invalidPriority":
      return labels.invalidPriorityMessage;
    case "invalidPercentage":
      return labels.invalidPercentageMessage;
    case "invalidCondition":
      return labels.invalidConditionMessage;
    case "invalidJsonValue":
      return labels.invalidJsonValueMessage;
    case "invalidScopeId":
      return labels.invalidScopeIdMessage;
    case "legacyRule":
      return labels.legacyRuleBeforeSaveMessage;
  }
}

function conditionTypeLabel(labels: FeatureFlagsAdminLabels, type: FlagConditionType): string {
  switch (type) {
    case "always":
      return labels.conditionAlwaysLabel;
    case "audience":
      return labels.conditionAudienceLabel;
    case "audience_group":
      return labels.conditionAudienceGroupLabel;
    case "percentage":
      return labels.conditionPercentageLabel;
    case "property_match":
      return labels.conditionPropertyLabel;
    case "expression":
      return labels.conditionExpressionLabel;
  }
}

function operatorLabel(labels: FeatureFlagsAdminLabels, operator: PropertyOperator): string {
  switch (operator) {
    case "eq":
      return labels.operatorEqLabel;
    case "neq":
      return labels.operatorNeqLabel;
    case "in":
      return labels.operatorInLabel;
    case "gt":
      return labels.operatorGtLabel;
    case "lt":
      return labels.operatorLtLabel;
  }
}

function Field({
  id,
  label,
  hint,
  children,
}: Readonly<{ id: string; label: string; hint?: string; children: ReactNode }>) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function ValueDraftEditor({
  id,
  value,
  labels,
  describe,
  onChange,
  disabled = false,
}: Readonly<{
  id: string;
  value: FlagValueDraft;
  labels: FeatureFlagsAdminLabels;
  describe: (value: FlagValueDraft) => string;
  onChange: (next: FlagValueDraft) => void;
  disabled?: boolean;
}>) {
  if (value.mode === "boolean") {
    return (
      <select
        id={id}
        aria-label={describe(value)}
        className={FIELD_CLASS}
        value={value.input}
        disabled={disabled}
        onChange={(event) => onChange({ mode: "boolean", input: event.target.value })}
      >
        <option value="false">{labels.offLabel}</option>
        <option value="true">{labels.onLabel}</option>
      </select>
    );
  }
  return (
    <Input
      id={id}
      aria-label={describe(value)}
      value={value.input}
      disabled={disabled}
      onChange={(event) => onChange({ mode: "json", input: event.target.value })}
    />
  );
}

function ConditionFields({
  index,
  condition,
  labels,
  onChange,
}: Readonly<{
  index: number;
  condition: FlagConditionDraft;
  labels: FeatureFlagsAdminLabels;
  onChange: (next: FlagConditionDraft) => void;
}>) {
  switch (condition.type) {
    case "always":
      return null;
    case "audience":
      return (
        <Field id={`flag-rule-${index}-audience-key`} label={labels.audienceKeyLabel}>
          <Input
            id={`flag-rule-${index}-audience-key`}
            value={condition.key}
            onChange={(event) => onChange({ type: "audience", key: event.target.value })}
          />
        </Field>
      );
    case "audience_group":
      return (
        <Field id={`flag-rule-${index}-audience-keys`} label={labels.audienceKeysLabel}>
          <Input
            id={`flag-rule-${index}-audience-keys`}
            value={condition.keys}
            onChange={(event) => onChange({ type: "audience_group", keys: event.target.value })}
          />
        </Field>
      );
    case "percentage":
      return (
        <div className="grid gap-3 md:grid-cols-2">
          <Field id={`flag-rule-${index}-percentage`} label={labels.percentageLabel}>
            <Input
              id={`flag-rule-${index}-percentage`}
              type="number"
              min={0}
              max={100}
              step="any"
              value={condition.percent}
              onChange={(event) => onChange({ ...condition, percent: event.target.value })}
            />
          </Field>
          <Field id={`flag-rule-${index}-seed`} label={labels.percentageSeedLabel}>
            <Input
              id={`flag-rule-${index}-seed`}
              value={condition.seed}
              onChange={(event) => onChange({ ...condition, seed: event.target.value })}
            />
          </Field>
        </div>
      );
    case "property_match":
      return (
        <div className="grid gap-3 md:grid-cols-3">
          <Field id={`flag-rule-${index}-property`} label={labels.propertyLabel}>
            <Input
              id={`flag-rule-${index}-property`}
              value={condition.property}
              onChange={(event) => onChange({ ...condition, property: event.target.value })}
            />
          </Field>
          <Field id={`flag-rule-${index}-operator`} label={labels.operatorLabel}>
            <select
              id={`flag-rule-${index}-operator`}
              className={FIELD_CLASS}
              value={condition.operator}
              onChange={(event) =>
                onChange({
                  ...condition,
                  operator: event.target.value as PropertyOperator,
                })
              }
            >
              {PROPERTY_OPERATORS.map((operator) => (
                <option key={operator} value={operator}>
                  {operatorLabel(labels, operator)}
                </option>
              ))}
            </select>
          </Field>
          <Field id={`flag-rule-${index}-property-value`} label={labels.propertyValueLabel}>
            <Input
              id={`flag-rule-${index}-property-value`}
              value={condition.value}
              onChange={(event) => onChange({ ...condition, value: event.target.value })}
            />
          </Field>
        </div>
      );
    case "expression":
      return (
        <Field id={`flag-rule-${index}-expression`} label={labels.expressionLabel}>
          <Input
            id={`flag-rule-${index}-expression`}
            value={condition.expr}
            onChange={(event) => onChange({ ...condition, expr: event.target.value })}
          />
        </Field>
      );
    case "unsupported":
      return (
        <div className="space-y-1.5">
          <p className="text-sm">{labels.conditionUnsupportedLabel}</p>
          <code className="block overflow-x-auto rounded bg-muted px-2 py-1 text-xs">
            {condition.raw}
          </code>
        </div>
      );
  }
}

export function FlagDetailFields({
  flag,
  labels,
  saveCatalog,
}: Readonly<{
  flag: FlagRow;
  labels: FeatureFlagsAdminLabels;
  saveCatalog: CatalogSubmit;
}>) {
  const [draft, setDraft] = useState<FlagDraft>(() => draftFromFlag(flag));
  const archived = flag.status === "archived";

  function edit(mutator: (current: FlagDraft) => FlagDraft): void {
    saveCatalog.reset();
    setDraft(mutator);
  }

  function updateRule(index: number, next: FlagRuleDraft): void {
    edit((current) => ({
      ...current,
      rules: current.rules.map((rule, ruleIndex) => (ruleIndex === index ? next : rule)),
    }));
  }

  function removeRule(index: number): void {
    edit((current) => ({
      ...current,
      rules: current.rules.filter((_rule, ruleIndex) => ruleIndex !== index),
    }));
  }

  function addRule(): void {
    edit((current) => ({
      ...current,
      rules: [
        ...current.rules,
        newRuleDraft(flag.type, flag.defaultValue, nextRulePriority(current.rules)),
      ],
    }));
  }

  async function save(): Promise<void> {
    saveCatalog.reset();
    const built = buildFlagUpdate(flag, draft);
    if (!built.ok) {
      saveCatalog.setError(draftErrorMessage(labels, built.error));
      return;
    }
    await saveCatalog.submit({
      action: "updateFlag",
      params: { flagId: flag.id, ...built.update },
      successMessage: labels.savedMessage,
    });
  }

  const error = saveCatalog.error;

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={archived} className="min-w-0 space-y-6 border-0 p-0">
        <Field id="flag-description" label={labels.descriptionLabel}>
          <Input
            id="flag-description"
            value={draft.description}
            onChange={(event) =>
              edit((current) => ({ ...current, description: event.target.value }))
            }
          />
        </Field>

        <div className="space-y-1.5">
          <Field
            id="flag-default-value"
            label={labels.defaultValueLabel}
            hint={labels.defaultValueHint}
          >
            <ValueDraftEditor
              id="flag-default-value"
              value={draft.defaultValue}
              labels={labels}
              describe={() => labels.defaultValueLabel}
              onChange={(next) => edit((current) => ({ ...current, defaultValue: next }))}
            />
          </Field>
          {draft.defaultValue.mode === "json" ? (
            <p className="text-xs text-muted-foreground">{labels.valueJsonLabel}</p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Field id="flag-off-value" label={labels.offValueLabel} hint={labels.offValueHint}>
            <ValueDraftEditor
              id="flag-off-value"
              value={draft.offValue}
              labels={labels}
              describe={() => labels.offValueLabel}
              disabled={flag.type !== "multivariate"}
              onChange={(next) => edit((current) => ({ ...current, offValue: next }))}
            />
          </Field>
          {draft.offValue.mode === "json" && flag.type === "multivariate" ? (
            <p className="text-xs text-muted-foreground">{labels.valueJsonLabel}</p>
          ) : null}
        </div>

        <section className="space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{labels.targetingTitle}</h3>
            <p className="text-xs text-muted-foreground">{labels.targetingDescription}</p>
          </div>
          {draft.rules.length === 0 ? (
            <p className="text-sm text-muted-foreground">{labels.noRulesLabel}</p>
          ) : (
            <div className="space-y-4">
              {draft.rules.map((rule, index) => (
                <fieldset key={rule.key} className="space-y-3 rounded-md border p-3">
                  <legend className="px-1 text-sm font-medium">
                    {fillLabelTemplate(labels.ruleTitleTemplate, { index: index + 1 })}
                  </legend>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => removeRule(index)}
                    >
                      {labels.removeRuleLabel}
                    </Button>
                  </div>
                  <div className="grid gap-3 md:grid-cols-2">
                    <Field id={`flag-rule-${index}-priority`} label={labels.priorityLabel}>
                      <Input
                        id={`flag-rule-${index}-priority`}
                        type="number"
                        min={0}
                        step={1}
                        value={rule.priority}
                        onChange={(event) =>
                          updateRule(index, { ...rule, priority: event.target.value })
                        }
                      />
                    </Field>
                    <Field id={`flag-rule-${index}-condition-type`} label={labels.conditionLabel}>
                      <select
                        id={`flag-rule-${index}-condition-type`}
                        className={FIELD_CLASS}
                        value={rule.condition.type === "unsupported" ? "" : rule.condition.type}
                        onChange={(event) => {
                          const nextType = event.target.value;
                          if (!nextType) return;
                          updateRule(index, {
                            ...rule,
                            condition: newConditionDraft(nextType as FlagConditionType),
                          });
                        }}
                      >
                        {rule.condition.type === "unsupported" ? (
                          <option value="" disabled>
                            {labels.conditionUnsupportedLabel}
                          </option>
                        ) : null}
                        {FLAG_CONDITION_TYPES.map((type) => (
                          <option key={type} value={type}>
                            {conditionTypeLabel(labels, type)}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <ConditionFields
                    index={index}
                    condition={rule.condition}
                    labels={labels}
                    onChange={(next) => updateRule(index, { ...rule, condition: next })}
                  />
                  <Field id={`flag-rule-${index}-value`} label={labels.valueLabel}>
                    <ValueDraftEditor
                      id={`flag-rule-${index}-value`}
                      value={rule.value}
                      labels={labels}
                      describe={() => labels.valueLabel}
                      onChange={(next) => updateRule(index, { ...rule, value: next })}
                    />
                  </Field>
                  {rule.value.mode === "json" ? (
                    <p className="text-xs text-muted-foreground">{labels.valueJsonLabel}</p>
                  ) : null}
                </fieldset>
              ))}
            </div>
          )}
          <Button type="button" variant="outline" onClick={addRule}>
            {labels.addRuleLabel}
          </Button>
        </section>

        <section className="space-y-3">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{labels.variantsTitle}</h3>
            <p className="text-xs text-muted-foreground">{labels.variantsDescription}</p>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <Field id="flag-variant-scope" label={labels.variantScopeLabel}>
              <Input
                id="flag-variant-scope"
                value={draft.variantId}
                placeholder={labels.scopePlaceholder}
                onChange={(event) =>
                  edit((current) => ({ ...current, variantId: event.target.value }))
                }
              />
            </Field>
            <Field id="flag-schema-scope" label={labels.schemaScopeLabel}>
              <Input
                id="flag-schema-scope"
                value={draft.schemaId}
                placeholder={labels.scopePlaceholder}
                onChange={(event) =>
                  edit((current) => ({ ...current, schemaId: event.target.value }))
                }
              />
            </Field>
          </div>
        </section>
      </fieldset>

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {saveCatalog.success && !archived ? (
        <Alert>
          <AlertDescription>{labels.savedMessage}</AlertDescription>
        </Alert>
      ) : null}

      {archived ? null : (
        <Button type="submit" disabled={saveCatalog.pending}>
          {saveCatalog.pending ? labels.savingLabel : labels.saveLabel}
        </Button>
      )}
    </form>
  );
}
