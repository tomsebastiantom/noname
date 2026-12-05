import type {
  FormAdminFieldDto,
  FormComputedDto,
  FormConditionClauseDto,
  FormConditionDto,
  FormEndingDto,
  FormExpressionDto,
  FormStepDto,
} from "@noname/contracts";
import { labelOf, resolveFieldLabel } from "@noname/documents";
import { useMemo, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import {
  addEndingToDraft,
  addStepToDraft,
  blankComputed,
  computedChoices,
  conditionClauses,
  conditionMode,
  defaultClause,
  describeCaseData,
  describeComputed,
  describeFieldCondition,
  draftDefinition,
  draftProblems,
  earlierFields,
  expressionFields,
  formatClauseValue,
  type LogicDraft,
  type LogicLabels,
  operatorsForField,
  parseClauseValue,
  promoteDefault,
  recordExpectation,
  runCases,
  sortStepFields,
  withClauses,
} from "./logic-model";

/**
 * The form logic builder — the operator-facing half of RFC-FORM-002.
 *
 * Everything here edits the same `FormDefinitionDto` the server validates and the renderer evaluates; the rules live
 * in `logic-model.ts` (pure, tested) so the builder cannot produce a definition publish would refuse: a condition
 * only offers earlier fields, an empty condition is removed rather than sent, a new ending is inserted before the
 * default, a new step is placed by its field's position, and moving a field re-normalises the steps. `draftProblems`
 * is the server's own validator, so "Save" is disabled exactly when the request would be refused.
 *
 * Copy is props (`labels`), never literals: the catalogue owns the visible strings (see the ledger's handoff).
 */

export function LogicEditor({
  draft,
  labels,
  locales,
  onDraft,
}: {
  draft: LogicDraft;
  labels: LogicLabels;
  locales: string[];
  onDraft: (draft: LogicDraft) => void;
}) {
  const defaultLocale = locales[0] ?? "en";
  // The table is re-run when the definition changes, not on every parent re-render: `runCases` evaluates every
  // fixture, and the panel re-renders on unrelated state (loading flags, notices).
  const cases = useMemo(() => runCases(draftDefinition(draft)), [draft]);
  const problems = useMemo(() => draftProblems(draftDefinition(draft)), [draft]);

  return (
    <div className="space-y-6">
      {problems.length > 0 ? (
        <div
          className="rounded-md border border-destructive/40 px-3 py-2 text-sm text-destructive"
          role="alert"
          data-logic-problems
        >
          <p className="font-medium">{labels.problemsHeading}</p>
          <ul className="mt-1 list-inside list-disc text-xs">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <HiddenAnswerPolicy draft={draft} labels={labels} onDraft={onDraft} />

      <VisibilitySection draft={draft} labels={labels} onDraft={onDraft} />

      <ComputedSection
        draft={draft}
        labels={labels}
        onDraft={onDraft}
        defaultLocale={defaultLocale}
      />

      <StepsSection draft={draft} labels={labels} onDraft={onDraft} defaultLocale={defaultLocale} />

      <EndingsSection
        draft={draft}
        labels={labels}
        onDraft={onDraft}
        defaultLocale={defaultLocale}
      />

      <TestCasesSection
        draft={draft}
        labels={labels}
        locales={locales}
        cases={cases}
        onDraft={onDraft}
        defaultLocale={defaultLocale}
      />
    </div>
  );
}

function HiddenAnswerPolicy({
  draft,
  labels,
  onDraft,
}: {
  draft: LogicDraft;
  labels: LogicLabels;
  onDraft: (draft: LogicDraft) => void;
}) {
  return (
    <section className="space-y-2 rounded-md border border-border p-3">
      <h2 className="text-sm font-semibold">{labels.policyHeading}</h2>
      <p className="text-xs text-muted-foreground">{labels.policyHint}</p>
      <select
        className="h-10 w-full max-w-sm rounded-md border border-input bg-background px-3 py-2 text-sm"
        value={draft.settings?.hiddenFieldPolicy ?? "reject"}
        onChange={(event) =>
          onDraft({
            ...draft,
            settings: {
              ...draft.settings,
              hiddenFieldPolicy: event.target.value === "drop" ? "drop" : "reject",
            },
          })
        }
      >
        <option value="reject">{labels.policyReject}</option>
        <option value="drop">{labels.policyDrop}</option>
      </select>
    </section>
  );
}

function VisibilitySection({
  draft,
  labels,
  onDraft,
}: {
  draft: LogicDraft;
  labels: LogicLabels;
  onDraft: (draft: LogicDraft) => void;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold">{labels.visibilityHeading}</h2>
        <p className="text-xs text-muted-foreground">{labels.visibilityHint}</p>
      </div>
      {draft.fields.map((field, index) => (
        <FieldConditionCard
          // biome-ignore lint/suspicious/noArrayIndexKey: editor rows are addressed by position
          key={`${field.key}-${index}`}
          draft={draft}
          labels={labels}
          index={index}
          onDraft={onDraft}
        />
      ))}
    </section>
  );
}

function FieldConditionCard({
  draft,
  labels,
  index,
  onDraft,
}: {
  draft: LogicDraft;
  labels: LogicLabels;
  index: number;
  onDraft: (draft: LogicDraft) => void;
}) {
  const field = draft.fields[index];
  if (!field) return null;
  const earlier = earlierFields(draft.fields, index);
  const label = resolveFieldLabel(field.label, undefined);
  const summary = describeFieldCondition(field.visibleIf, draft.fields);

  function patchField(patch: Partial<FormAdminFieldDto>) {
    onDraft({
      ...draft,
      fields: draft.fields.map((candidate, position) =>
        position === index ? { ...candidate, ...patch } : candidate,
      ),
    });
  }

  return (
    <div className="rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-sm font-medium">{label || field.key}</span>
          <span className="ml-2 font-mono text-[11px] text-muted-foreground">{field.key}</span>
        </div>
        {summary ? <span className="text-xs text-muted-foreground">{summary}</span> : null}
      </div>

      {earlier.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">{labels.firstFieldHint}</p>
      ) : (
        <div className="mt-2 space-y-3">
          <ConditionEditor
            title={labels.showOnlyWhen}
            labels={labels}
            options={earlier}
            condition={field.visibleIf}
            onChange={(next) => patchField({ visibleIf: next })}
          />
          <ConditionEditor
            title={labels.requiredOnlyWhen}
            labels={labels}
            options={earlier}
            condition={field.requiredIf}
            onChange={(next) => patchField({ requiredIf: next })}
          />
        </div>
      )}
    </div>
  );
}

function ConditionEditor({
  title,
  labels,
  options,
  condition,
  onChange,
}: {
  title: string;
  labels: LogicLabels;
  /** What a clause may name — earlier fields, or (for an ending) fields plus computed values. */
  options: FormAdminFieldDto[];
  condition: FormConditionDto | undefined;
  onChange: (next: FormConditionDto | undefined) => void;
}) {
  const mode = condition ? conditionMode(condition) : "all";
  const clauses = condition ? conditionClauses(condition) : [];
  const starter = options[options.length - 1];

  function setClauses(next: FormConditionDto[], nextMode = mode) {
    onChange(withClauses(nextMode, next));
  }

  function setClause(position: number, clause: FormConditionClauseDto) {
    setClauses(clauses.map((candidate, index) => (index === position ? clause : candidate)));
  }

  return (
    <div className="rounded border border-border/60 p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {title}
        </span>
        <div className="flex items-center gap-1.5">
          {clauses.length > 1 ? (
            <select
              className="h-8 rounded border border-input bg-background px-2 text-xs"
              value={mode}
              onChange={(event) =>
                setClauses(clauses, event.target.value === "any" ? "any" : "all")
              }
            >
              <option value="all">{labels.allOf}</option>
              <option value="any">{labels.anyOf}</option>
            </select>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={!starter}
            onClick={() => {
              if (!starter) return;
              setClauses([...clauses, defaultClause(starter)]);
            }}
          >
            {labels.addCondition}
          </Button>
          {condition ? (
            <Button size="sm" variant="ghost" onClick={() => onChange(undefined)}>
              {labels.clearCondition}
            </Button>
          ) : null}
        </div>
      </div>

      {clauses.length === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">{labels.alwaysShown}</p>
      ) : (
        <div className="mt-2 space-y-1.5">
          {clauses.map((clause, position) => {
            if (!("field" in clause)) return null;
            const selected = options.find((candidate) => candidate.key === clause.field);
            return (
              <ClauseRow
                // biome-ignore lint/suspicious/noArrayIndexKey: clauses are addressed by position
                key={`${clause.field}-${position}`}
                labels={labels}
                options={options}
                clause={clause}
                field={selected}
                onChange={(next) => setClause(position, next)}
                onRemove={() => setClauses(clauses.filter((_, index) => index !== position))}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function ClauseRow({
  labels,
  options,
  clause,
  field,
  onChange,
  onRemove,
}: {
  labels: LogicLabels;
  options: FormAdminFieldDto[];
  clause: FormConditionClauseDto;
  field: FormAdminFieldDto | undefined;
  onChange: (clause: FormConditionClauseDto) => void;
  onRemove: () => void;
}) {
  const operators = operatorsForField(field);
  const choices = field?.options ?? [];
  return (
    <div className="flex flex-wrap items-end gap-1.5">
      <select
        className="h-9 rounded border border-input bg-background px-2 text-xs"
        value={clause.field}
        onChange={(event) => {
          const next = options.find((candidate) => candidate.key === event.target.value);
          if (next) onChange(defaultClause(next));
        }}
      >
        {options.map((candidate) => (
          <option key={candidate.key} value={candidate.key}>
            {labelOf(candidate)}
          </option>
        ))}
      </select>
      <select
        className="h-9 rounded border border-input bg-background px-2 text-xs"
        value={clause.operator}
        onChange={(event) => {
          const operator = event.target.value as FormConditionClauseDto["operator"];
          onChange({
            ...clause,
            operator,
            value: operator === "exists" ? undefined : (clause.value ?? ""),
          });
        }}
      >
        {operators.map((operator) => (
          <option key={operator} value={operator}>
            {labels.operators[operator] ?? operator}
          </option>
        ))}
      </select>
      {clause.operator === "exists" ? null : choices.length > 0 && clause.operator === "equals" ? (
        <select
          className="h-9 rounded border border-input bg-background px-2 text-xs"
          value={String(clause.value ?? "")}
          onChange={(event) => onChange({ ...clause, value: event.target.value })}
        >
          {choices.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field?.type === "checkbox" ? (
        <select
          className="h-9 rounded border border-input bg-background px-2 text-xs"
          value={String(clause.value ?? "false")}
          onChange={(event) => onChange({ ...clause, value: event.target.value === "true" })}
        >
          <option value="true">{labels.booleanTrue}</option>
          <option value="false">{labels.booleanFalse}</option>
        </select>
      ) : (
        <Input
          className="h-9 w-40 text-xs"
          value={formatClauseValue(clause.value)}
          placeholder={clause.operator === "in" ? labels.valueList : labels.value}
          onChange={(event) =>
            onChange({
              ...clause,
              value: parseClauseValue(field, clause.operator, event.target.value),
            })
          }
        />
      )}
      <Button size="sm" variant="ghost" onClick={onRemove}>
        {labels.remove}
      </Button>
    </div>
  );
}

function ComputedSection({
  draft,
  labels,
  onDraft,
  defaultLocale,
}: {
  draft: LogicDraft;
  labels: LogicLabels;
  onDraft: (draft: LogicDraft) => void;
  defaultLocale: string;
}) {
  function patch(position: number, next: Partial<FormComputedDto>) {
    onDraft({
      ...draft,
      computed: draft.computed.map((entry, index) =>
        index === position ? { ...entry, ...next } : entry,
      ),
    });
  }

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{labels.computedHeading}</h2>
          <p className="text-xs text-muted-foreground">{labels.computedHint}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            onDraft({
              ...draft,
              computed: [...draft.computed, blankComputed(draft.computed, draft.fields)],
            })
          }
        >
          {labels.addValue}
        </Button>
      </div>

      {draft.computed.map((entry, position) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: editor rows are addressed by position
        <div key={`${entry.key}-${position}`} className="space-y-2 rounded-md border p-3">
          <div className="grid gap-2 md:grid-cols-4">
            <div className="space-y-1">
              <Label>{labels.key}</Label>
              <Input
                className="font-mono text-xs"
                value={entry.key}
                onChange={(event) => patch(position, { key: event.target.value })}
              />
            </div>
            <div className="space-y-1 md:col-span-2">
              <Label>{labels.label}</Label>
              <Input
                value={resolveFieldLabel(entry.label, defaultLocale)}
                onChange={(event) => patch(position, { label: event.target.value })}
              />
            </div>
            <div className="flex items-end gap-2">
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={entry.showToRespondent === true}
                  onChange={(event) => patch(position, { showToRespondent: event.target.checked })}
                />
                {labels.showToVisitor}
              </label>
            </div>
          </div>

          <p className="font-mono text-xs text-muted-foreground">
            = {describeComputed(entry, draft.fields, draft.computed)}
          </p>

          <ExpressionEditor
            expression={entry.expression}
            labels={labels}
            fields={expressionFields(draft.fields, draft.computed, entry.key).field}
            computed={expressionFields(draft.fields, draft.computed, entry.key).computed}
            onChange={(expression) => patch(position, { expression })}
          />

          <div className="flex justify-end">
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                onDraft({
                  ...draft,
                  computed: draft.computed.filter((_, index) => index !== position),
                })
              }
            >
              {labels.remove}
            </Button>
          </div>
        </div>
      ))}
    </section>
  );
}

const SUPPORTED_OPERATORS = [
  "const",
  "field",
  "add",
  "sub",
  "mul",
  "div",
  "sum",
  "min",
  "max",
  "avg",
  "round",
  "count",
  "length",
  "map",
  "if",
] as const;

function ExpressionEditor({
  expression,
  labels,
  fields,
  computed,
  onChange,
  depth = 0,
}: {
  expression: FormExpressionDto;
  labels: LogicLabels;
  fields: FormAdminFieldDto[];
  computed: FormComputedDto[];
  onChange: (expression: FormExpressionDto) => void;
  depth?: number;
}) {
  const operator = expressionOperator(expression);
  const numericFields = fields.filter(
    (field) => field.type === "number" || field.type === "rating",
  );
  const answerChoices = [...numericFields, ...computed];

  return (
    <div className="space-y-1.5 rounded border border-border/60 p-2" data-depth={depth}>
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          className="h-9 rounded border border-input bg-background px-2 text-xs"
          value={operator}
          onChange={(event) => onChange(defaultExpression(event.target.value, fields))}
        >
          {SUPPORTED_OPERATORS.map((candidate) => (
            <option key={candidate} value={candidate}>
              {labels.expressions[candidate] ?? candidate}
            </option>
          ))}
        </select>

        {operator === "const" ? (
          <Input
            className="h-9 w-28 text-xs"
            type="number"
            value={String(asConstant(expression))}
            onChange={(event) => onChange({ const: Number(event.target.value) })}
          />
        ) : null}

        {operator === "field" ? (
          <select
            className="h-9 rounded border border-input bg-background px-2 text-xs"
            value={asField(expression)}
            onChange={(event) => onChange({ field: event.target.value })}
          >
            {answerChoices.map((candidate) => (
              <option key={candidate.key} value={candidate.key}>
                {labelOf(candidate)}
              </option>
            ))}
          </select>
        ) : null}

        {operator === "count" || operator === "length" ? (
          <select
            className="h-9 rounded border border-input bg-background px-2 text-xs"
            value={String((expression as Record<string, unknown>)[operator] ?? "")}
            onChange={(event) => onChange({ [operator]: event.target.value } as FormExpressionDto)}
          >
            <option value="">{labels.chooseAnswer}</option>
            {fields.map((field) => (
              <option key={field.key} value={field.key}>
                {labelOf(field)}
              </option>
            ))}
          </select>
        ) : null}

        {operator === "map" ? (
          <MapEditor expression={expression} labels={labels} fields={fields} onChange={onChange} />
        ) : null}

        {["add", "sub", "mul", "div"].includes(operator) ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <ExpressionEditor
              expression={binaryLeft(expression)}
              labels={labels}
              fields={fields}
              computed={computed}
              onChange={(next) => onChange(withBinary(operator, next, binaryRight(expression)))}
              depth={depth + 1}
            />
            <ExpressionEditor
              expression={binaryRight(expression)}
              labels={labels}
              fields={fields}
              computed={computed}
              onChange={(next) => onChange(withBinary(operator, binaryLeft(expression), next))}
              depth={depth + 1}
            />
          </div>
        ) : null}

        {["sum", "min", "max", "avg"].includes(operator) ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {(aggregateOperands(expression) ?? []).map((operand, index) => (
              <ExpressionEditor
                // biome-ignore lint/suspicious/noArrayIndexKey: positional operands of one expression
                key={`${operator}-${index}`}
                expression={operand}
                labels={labels}
                fields={fields}
                computed={computed}
                onChange={(next) =>
                  onChange({
                    [operator]: (aggregateOperands(expression) ?? []).map((item, position) =>
                      position === index ? next : item,
                    ),
                  } as FormExpressionDto)
                }
                depth={depth + 1}
              />
            ))}
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                onChange({
                  [operator]: [...(aggregateOperands(expression) ?? []), { const: 0 }],
                } as FormExpressionDto)
              }
            >
              {labels.addTerm}
            </Button>
          </div>
        ) : null}

        {operator === "round" ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <ExpressionEditor
              expression={roundOperand(expression)}
              labels={labels}
              fields={fields}
              computed={computed}
              onChange={(next) => onChange({ round: [next, roundPlaces(expression)] })}
              depth={depth + 1}
            />
            <Input
              className="h-9 w-20 text-xs"
              type="number"
              min={0}
              max={4}
              value={roundPlaces(expression)}
              onChange={(event) =>
                onChange({ round: [roundOperand(expression), Number(event.target.value)] })
              }
            />
          </div>
        ) : null}

        {operator === "if" ? (
          <div className="space-y-1.5">
            <ConditionEditor
              title={labels.showOnlyWhen}
              labels={labels}
              options={[...fields, ...computedChoices(computed)]}
              condition={ifCondition(expression)}
              onChange={(next) => {
                if (!next) return;
                onChange({ if: [next, ifThen(expression), ifElse(expression)] });
              }}
            />
            <ExpressionEditor
              expression={ifThen(expression)}
              labels={labels}
              fields={fields}
              computed={computed}
              onChange={(next) =>
                onChange({
                  if: [ifCondition(expression) ?? { all: [] }, next, ifElse(expression)],
                })
              }
              depth={depth + 1}
            />
            <ExpressionEditor
              expression={ifElse(expression)}
              labels={labels}
              fields={fields}
              computed={computed}
              onChange={(next) =>
                onChange({
                  if: [ifCondition(expression) ?? { all: [] }, ifThen(expression), next],
                })
              }
              depth={depth + 1}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MapEditor({
  expression,
  labels,
  fields,
  onChange,
}: {
  expression: FormExpressionDto;
  labels: LogicLabels;
  fields: FormAdminFieldDto[];
  onChange: (expression: FormExpressionDto) => void;
}) {
  const lookup = (expression as { map?: { field: string; table: Record<string, number> } }).map;
  const field = lookup?.field ?? "";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <select
        className="h-9 rounded border border-input bg-background px-2 text-xs"
        value={field}
        onChange={(event) =>
          onChange({
            map: { field: event.target.value, table: lookup?.table ?? { yes: 1, no: 0 } },
          })
        }
      >
        <option value="">{labels.chooseAnswer}</option>
        {fields.map((candidate) => (
          <option key={candidate.key} value={candidate.key}>
            {labelOf(candidate)}
          </option>
        ))}
      </select>
      <Input
        className="h-9 w-64 font-mono text-[11px]"
        value={(lookup?.table ? Object.entries(lookup.table) : [])
          .map(([key, value]) => `${key}=${value}`)
          .join(", ")}
        placeholder={labels.mapExample}
        onChange={(event) => {
          const table: Record<string, number> = {};
          for (const piece of event.target.value.split(",")) {
            const [key, raw] = piece.split("=").map((part) => part.trim());
            if (!key || raw === undefined) continue;
            const parsed = Number(raw);
            // A non-numeric score is not silently a zero: it is not committed at all, so the table never lies.
            if (!Number.isFinite(parsed)) continue;
            table[key] = parsed;
          }
          onChange({ map: { field, table } });
        }}
      />
    </div>
  );
}

function StepsSection({
  draft,
  labels,
  onDraft,
  defaultLocale,
}: {
  draft: LogicDraft;
  labels: LogicLabels;
  onDraft: (draft: LogicDraft) => void;
  defaultLocale: string;
}) {
  const [problem, setProblem] = useState<string | null>(null);

  function patch(position: number, next: Partial<FormStepDto>) {
    onDraft({
      ...draft,
      steps: draft.steps.map((step, index) => (index === position ? { ...step, ...next } : step)),
    });
  }

  const assigned = new Map<string, number>();
  draft.steps.forEach((step, index) => {
    for (const key of step.fields) assigned.set(key, index);
  });

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{labels.stepsHeading}</h2>
          <p className="text-xs text-muted-foreground">{labels.stepsHint}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const added = addStepToDraft(draft);
            setProblem(added.problem);
            if (!added.problem) onDraft(added.draft);
          }}
        >
          {labels.addStep}
        </Button>
      </div>

      {problem ? (
        <p
          className="rounded border border-destructive/40 px-2 py-1 text-xs text-destructive"
          role="alert"
        >
          {problem}
        </p>
      ) : null}

      {draft.steps.map((step, position) => {
        const firstIndex = draft.fields.findIndex((field) => step.fields.includes(field.key));
        const earlier = firstIndex > 0 ? draft.fields.slice(0, firstIndex) : [];
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: editor rows are addressed by position
          <div key={`${step.key}-${position}`} className="space-y-2 rounded-md border p-3">
            <div className="grid gap-2 md:grid-cols-3">
              <div className="space-y-1">
                <Label>{labels.key}</Label>
                <Input
                  className="font-mono text-xs"
                  value={step.key}
                  onChange={(event) => patch(position, { key: event.target.value })}
                />
              </div>
              <div className="space-y-1 md:col-span-2">
                <Label>{labels.stepTitle}</Label>
                <Input
                  value={resolveFieldLabel(step.title, defaultLocale)}
                  onChange={(event) => patch(position, { title: event.target.value })}
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {draft.fields.map((field) => {
                const owner = assigned.get(field.key);
                const checked = step.fields.includes(field.key);
                return (
                  <label
                    key={field.key}
                    className="flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={owner !== undefined && owner !== position}
                      onChange={(event) =>
                        patch(position, {
                          // Definition rules are positional (`step_order`), so the list is re-sorted on every
                          // toggle: removing and re-adding a field must not reorder the step.
                          fields: sortStepFields(
                            event.target.checked
                              ? [...step.fields, field.key]
                              : step.fields.filter((key) => key !== field.key),
                            draft.fields,
                          ),
                        })
                      }
                    />
                    {labelOf(field)}
                  </label>
                );
              })}
            </div>

            <ConditionEditor
              title={labels.stepShowOnlyWhen}
              labels={labels}
              options={earlier}
              condition={step.visibleIf}
              onChange={(next) => patch(position, { visibleIf: next })}
            />

            <div className="flex justify-end">
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  onDraft({ ...draft, steps: draft.steps.filter((_, index) => index !== position) })
                }
              >
                {labels.removeStep}
              </Button>
            </div>
          </div>
        );
      })}
    </section>
  );
}

function EndingsSection({
  draft,
  labels,
  onDraft,
  defaultLocale,
}: {
  draft: LogicDraft;
  labels: LogicLabels;
  onDraft: (draft: LogicDraft) => void;
  defaultLocale: string;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  // An ending may read a computed value — that is what "score → outcome bands" is (`score at least 80`).
  const choices = [...draft.fields, ...computedChoices(draft.computed)];

  function patch(position: number, next: Partial<FormEndingDto>) {
    onDraft({
      ...draft,
      endings: draft.endings.map((ending, index) =>
        index === position ? { ...ending, ...next } : ending,
      ),
    });
  }

  return (
    <section className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{labels.endingsHeading}</h2>
          <p className="text-xs text-muted-foreground">{labels.endingsHint}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            const added = addEndingToDraft(draft);
            setProblem(added.problem);
            if (!added.problem) onDraft(added.draft);
          }}
        >
          {labels.addEnding}
        </Button>
      </div>

      {problem ? (
        <p
          className="rounded border border-destructive/40 px-2 py-1 text-xs text-destructive"
          role="alert"
        >
          {problem}
        </p>
      ) : null}

      {draft.endings.map((ending, position) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: editor rows are addressed by position
        <div key={`${ending.key}-${position}`} className="space-y-2 rounded-md border p-3">
          <div className="grid gap-2 md:grid-cols-4">
            <div className="space-y-1">
              <Label>{labels.key}</Label>
              <Input
                className="font-mono text-xs"
                value={ending.key}
                onChange={(event) => patch(position, { key: event.target.value })}
              />
            </div>
            <div className="space-y-1 md:col-span-2">
              <Label>{labels.stepTitle}</Label>
              <Input
                value={resolveFieldLabel(ending.title, defaultLocale)}
                onChange={(event) => patch(position, { title: event.target.value })}
              />
            </div>
            <div className="space-y-1">
              <Label>{labels.redirect}</Label>
              <Input
                value={ending.redirectPath ?? ""}
                placeholder={labels.redirectExample}
                onChange={(event) =>
                  patch(position, { redirectPath: event.target.value || undefined })
                }
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label>{`${labels.message} · ${labels.pipingHint}`}</Label>
            <textarea
              rows={2}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              value={typeof ending.body === "string" ? ending.body : ""}
              placeholder={labels.messagePlaceholder}
              onChange={(event) => patch(position, { body: event.target.value || undefined })}
            />
          </div>

          <label className="flex items-center gap-2 text-xs">
            <input
              type="radio"
              name="form-default-ending"
              checked={ending.default === true}
              onChange={() => {
                const promoted = promoteDefault(draft.endings, ending.key, draft.fields);
                setProblem(promoted.problem);
                if (!promoted.problem) onDraft({ ...draft, endings: promoted.endings });
              }}
            />
            {labels.makeDefault}
          </label>

          {ending.default === true ? (
            <p className="text-xs text-muted-foreground">{labels.defaultLastHint}</p>
          ) : (
            <ConditionEditor
              title={labels.reachWhen}
              labels={labels}
              options={choices}
              condition={ending.visibleIf}
              onChange={(next) => patch(position, { visibleIf: next })}
            />
          )}

          <div className="flex justify-end">
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                onDraft({
                  ...draft,
                  endings: draft.endings.filter((_, index) => index !== position),
                })
              }
            >
              {labels.removeEnding}
            </Button>
          </div>
        </div>
      ))}
    </section>
  );
}

function TestCasesSection({
  draft,
  labels,
  locales,
  cases,
  onDraft,
  defaultLocale,
}: {
  draft: LogicDraft;
  labels: LogicLabels;
  locales: string[];
  cases: ReturnType<typeof runCases>;
  onDraft: (draft: LogicDraft) => void;
  defaultLocale: string;
}) {
  const [name, setName] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-sm font-semibold">{labels.casesHeading}</h2>
        <p className="text-xs text-muted-foreground">{labels.casesHint}</p>
      </div>

      {cases.length > 0 ? (
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left">
              <tr>
                <th className="px-3 py-2 font-medium">{labels.caseName}</th>
                <th className="px-3 py-2 font-medium">{labels.caseAnswers}</th>
                <th className="px-3 py-2 font-medium">{labels.caseExpected}</th>
                <th className="px-3 py-2 font-medium">{labels.caseResult}</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {cases.map((entry, position) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: cases are addressed by position
                <tr key={`${entry.name}-${position}`} className="border-t align-top">
                  <td className="px-3 py-2">{entry.name}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {describeCaseData(draft.logicTests[position]?.data ?? {}, labels.noAnswers)}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {entry.expected.visible.join(", ") || labels.noAnswers}
                    <br />
                    {entry.expected.ending ?? labels.noAnswers}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {entry.passed ? (
                      <span className="text-emerald-600">{labels.casePass}</span>
                    ) : (
                      <span className="text-destructive">
                        {labels.caseFail}: {entry.actual.visible.join(", ") || labels.noAnswers} /{" "}
                        {entry.actual.ending ?? labels.noAnswers}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        onDraft({
                          ...draft,
                          logicTests: draft.logicTests.filter((_, index) => index !== position),
                        })
                      }
                    >
                      {labels.remove}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{labels.noCases}</p>
      )}

      <div className="space-y-2 rounded-md border border-border p-3">
        <div className="space-y-1">
          <Label>{labels.caseName}</Label>
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </div>
        <div className="grid gap-2 md:grid-cols-3">
          {draft.fields.map((field) => (
            <div key={field.key} className="space-y-1">
              <Label>
                {resolveFieldLabel(field.label, defaultLocale)}{" "}
                <span className="font-mono text-[10px] text-muted-foreground">{field.key}</span>
              </Label>
              <Input
                value={answers[field.key] ?? ""}
                onChange={(event) => setAnswers({ ...answers, [field.key]: event.target.value })}
              />
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{locales.join(", ") || defaultLocale}</p>
        <Button
          size="sm"
          disabled={!name.trim()}
          onClick={() => {
            const data: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(answers)) {
              if (value.trim().length === 0) continue;
              data[key] = value;
            }
            onDraft({
              ...draft,
              logicTests: [...draft.logicTests, recordExpectation(draft, name.trim(), data)],
            });
            setName("");
            setAnswers({});
          }}
        >
          {labels.recordCase}
        </Button>
      </div>
    </section>
  );
}

// --- expression node readers/writers ---------------------------------------
// The AST is closed; these helpers keep the editor's JSX from casting at every branch.

function expressionOperator(expression: FormExpressionDto): string {
  if (typeof expression === "number") return "const";
  const key = Object.keys(expression)[0];
  return key ?? "const";
}

function asConstant(expression: FormExpressionDto): number {
  if (typeof expression === "number") return expression;
  const value = (expression as { const?: unknown }).const;
  return typeof value === "number" ? value : 0;
}

function asField(expression: FormExpressionDto): string {
  if (typeof expression === "number") return "";
  const value = (expression as { field?: unknown }).field;
  return typeof value === "string" ? value : "";
}

function binaryLeft(expression: FormExpressionDto): FormExpressionDto {
  if (typeof expression === "number") return 0;
  for (const key of ["add", "sub", "mul", "div"] as const) {
    const pair = (expression as Record<string, unknown>)[key];
    if (Array.isArray(pair) && pair.length === 2) return pair[0] as FormExpressionDto;
  }
  return 0;
}

function binaryRight(expression: FormExpressionDto): FormExpressionDto {
  if (typeof expression === "number") return 0;
  for (const key of ["add", "sub", "mul", "div"] as const) {
    const pair = (expression as Record<string, unknown>)[key];
    if (Array.isArray(pair) && pair.length === 2) return pair[1] as FormExpressionDto;
  }
  return 0;
}

function withBinary(
  operator: string,
  left: FormExpressionDto,
  right: FormExpressionDto,
): FormExpressionDto {
  return { [operator]: [left, right] } as FormExpressionDto;
}

function ifCondition(expression: FormExpressionDto): FormConditionDto | undefined {
  if (typeof expression === "number") return undefined;
  const pair = (expression as { if?: [FormConditionDto, FormExpressionDto, FormExpressionDto] }).if;
  return pair ? pair[0] : undefined;
}

function ifThen(expression: FormExpressionDto): FormExpressionDto {
  if (typeof expression === "number") return 0;
  const pair = (expression as { if?: [FormConditionDto, FormExpressionDto, FormExpressionDto] }).if;
  return pair ? pair[1] : 0;
}

function ifElse(expression: FormExpressionDto): FormExpressionDto {
  if (typeof expression === "number") return 0;
  const pair = (expression as { if?: [FormConditionDto, FormExpressionDto, FormExpressionDto] }).if;
  return pair ? pair[2] : 0;
}

function aggregateOperands(expression: FormExpressionDto): FormExpressionDto[] | null {
  if (typeof expression === "number") return null;
  for (const key of ["sum", "min", "max", "avg"] as const) {
    const list = (expression as Record<string, unknown>)[key];
    if (Array.isArray(list)) return list as FormExpressionDto[];
  }
  return null;
}

function roundOperand(expression: FormExpressionDto): FormExpressionDto {
  if (typeof expression === "number") return 0;
  const pair = (expression as { round?: [FormExpressionDto, number] }).round;
  return pair ? pair[0] : 0;
}

function roundPlaces(expression: FormExpressionDto): number {
  if (typeof expression === "number") return 2;
  const pair = (expression as { round?: [FormExpressionDto, number] }).round;
  return pair ? pair[1] : 2;
}

function defaultExpression(operator: string, fields: FormAdminFieldDto[] = []): FormExpressionDto {
  const firstField = fields[0];
  switch (operator) {
    case "field":
      return { field: firstField?.key ?? "" };
    case "add":
    case "sub":
    case "mul":
    case "div":
      return { [operator]: [0, 0] } as FormExpressionDto;
    case "sum":
    case "min":
    case "max":
    case "avg":
      return { [operator]: [0, 0] } as FormExpressionDto;
    case "round":
      return { round: [0, 2] };
    case "count":
      return { count: firstField?.key ?? "" };
    case "length":
      return { length: firstField?.key ?? "" };
    case "map":
      return { map: { field: firstField?.key ?? "", table: { yes: 1, no: 0 } } };
    case "if":
      return {
        if: [{ all: [{ field: firstField?.key ?? "", operator: "exists" }] }, 0, 0],
      };
    default:
      return { const: 0 };
  }
}
