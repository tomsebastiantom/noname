import type { WorkflowValidationIssueDto } from "@noname/contracts/workflows";
import { useEffect, useState } from "react";
import {
  coerceScalar,
  defaultValueFor,
  describeSchema,
  durationUnits,
  isJsonObject,
  type JsonSchema,
  publishedOperators,
  readSchema,
  type StepBranch,
  valueToText,
} from "../../../core/workflows/json-schema";
import {
  type AudienceOption,
  addSwitchCase,
  audienceCondition,
  type ConditionRow,
  conditionFromRows,
  conditionRows,
  type DraftSwitchCase,
  END_TARGET,
  setConditionOperator,
  switchCases,
  switchCasesToParams,
  targetOptionsFor,
} from "../../../core/workflows/model";
import { fillWorkflowLabel, type ParamEditorLabels } from "./workflows-admin-labels";

/**
 * The schema-driven parameter editor.
 *
 * Every control is chosen from the JSON Schema the capability manifest publishes — the schema generated from the
 * server's own zod validator. There is no per-kind form here and no client-side legality check: the editor can draw a
 * parameter, never decide that a document is publishable. A node it does not recognise becomes a JSON text field, so an
 * unfamiliar schema is editable instead of silently dropped.
 *
 * Target fields (`next`, `catch`, `onTimeout`, `goto`) get a picker of the draft's step ids because the schema can only
 * say "a step id"; the picker is a convenience, not a constraint.
 */

export interface ParamEditorContext {
  /** Step ids of the enclosing document, for target pickers. Nested steps have no targets, so this is empty there. */
  stepIds: string[];
  /** The real audience list, for the resolve/switch pickers. */
  audiences: AudienceOption[];
  /** `<resolve fact>` pairs already authored, so a switch branch can test an audience that will exist. */
  audienceFacts: Array<{ audienceKey: string; fact: string }>;
}

export interface ParamEditorProps {
  schema: JsonSchema;
  value: unknown;
  onChange: (value: unknown) => void;
  context: ParamEditorContext;
  labels: ParamEditorLabels;
  /** Full issue path of this node, e.g. `steps[0].params.trigger`. */
  issuePath: string;
  issues: WorkflowValidationIssueDto[];
  label?: string;
  /** Extra notes keyed by field name, for a constraint the schema cannot state (e.g. a documented runtime gap). */
  notes?: Record<string, string>;
  /** The parameter name, used only to pick a target control for `next`/`catch`/`goto`/`onTimeout`. */
  fieldName?: string;
  required?: boolean;
  depth?: number;
}

const TARGET_FIELDS = new Set(["next", "catch", "onTimeout", "goto"]);
const MAX_DEPTH = 8;

function messagesAt(issues: WorkflowValidationIssueDto[], path: string) {
  return issues.filter((issue) => issue.path === path);
}

function FieldMessages({
  issues,
  path,
}: Readonly<{ issues: WorkflowValidationIssueDto[]; path: string }>) {
  const messages = messagesAt(issues, path);
  if (messages.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-destructive">
      {messages.map((issue) => (
        <li key={`${issue.code}:${issue.path}:${issue.message}`}>{issue.message}</li>
      ))}
    </ul>
  );
}

export function ParamEditor(props: ParamEditorProps) {
  const {
    schema,
    value,
    onChange,
    context,
    labels,
    issuePath,
    issues,
    fieldName,
    notes,
    depth = 0,
  } = props;
  const shape = readSchema(schema);

  if (depth > MAX_DEPTH) {
    return (
      <JsonValueEditor
        value={value}
        onChange={onChange}
        labels={labels}
        issuePath={issuePath}
        issues={issues}
      />
    );
  }

  if (shape.kind === "object") {
    const object = isJsonObject(value) ? value : {};
    return (
      <div className="space-y-2">
        {shape.fields.length === 0 ? (
          <p className="text-xs text-muted-foreground">{describeSchema(schema, labels)}</p>
        ) : null}
        {shape.fields.map((field) => {
          const fieldPath = `${issuePath}.${field.name}`;
          return (
            <div key={field.name}>
              <div className="text-xs font-medium">
                {field.name}
                {field.required ? <span className="text-destructive"> *</span> : null}
                <span className="ml-2 font-normal text-muted-foreground">
                  {describeSchema(field.schema, labels)}
                </span>
              </div>
              {notes?.[field.name] ? (
                <p className="mt-0.5 text-xs text-muted-foreground">{notes[field.name]}</p>
              ) : null}
              <div className="mt-1">
                <ParamEditor
                  schema={field.schema}
                  value={object[field.name]}
                  required={field.required}
                  fieldName={field.name}
                  context={context}
                  labels={labels}
                  issuePath={fieldPath}
                  issues={issues}
                  depth={depth + 1}
                  onChange={(next) => onChange(withField(object, field.name, next, field.required))}
                />
              </div>
            </div>
          );
        })}
        <FieldMessages issues={issues} path={issuePath} />
      </div>
    );
  }

  if (shape.kind === "record") {
    return (
      <RecordEditor
        value={isJsonObject(value) ? value : {}}
        valueSchema={shape.value}
        onChange={onChange}
        context={context}
        labels={labels}
        issuePath={issuePath}
        issues={issues}
        depth={depth}
      />
    );
  }

  if (shape.kind === "array") {
    const itemShape = readSchema(shape.item);
    const items = Array.isArray(value) ? value : [];
    if (itemShape.kind === "stepUnion") {
      return (
        <NestedStepList
          branches={itemShape.branches}
          items={items}
          onChange={onChange}
          labels={labels}
          issuePath={issuePath}
          issues={issues}
          maxItems={shape.maxItems}
        />
      );
    }
    const itemFields =
      itemShape.kind === "object" ? itemShape.fields.map((field) => field.name) : [];
    if (itemFields.includes("goto") && itemFields.includes("when")) {
      return (
        <SwitchCasesEditor
          cases={switchCases(items)}
          onChange={(cases) => onChange(switchCasesToParams(cases))}
          operators={publishedOperators(schema)}
          stepIds={context.stepIds}
          audiences={context.audiences}
          audienceFacts={context.audienceFacts}
          labels={labels}
          issuePath={issuePath}
          issues={issues}
        />
      );
    }
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">
          {fillWorkflowLabel(labels.itemCountTemplate, {
            count: items.length,
            schema: describeSchema(shape.item, labels),
          })}
          {shape.maxItems !== null
            ? fillWorkflowLabel(labels.maxItemsSuffixTemplate, { max: shape.maxItems })
            : ""}
        </p>
        {items.map((item, index) => (
          <div key={valueToText(item)} className="rounded border border-border p-2">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs text-muted-foreground">
                {fillWorkflowLabel(labels.itemLabelTemplate, { index: index + 1 })}
              </span>
              <button
                type="button"
                className="text-xs underline"
                onClick={() => onChange(items.filter((_, at) => at !== index))}
              >
                {labels.removeLabel}
              </button>
            </div>
            <ParamEditor
              schema={shape.item}
              value={item}
              onChange={(next) =>
                onChange(items.map((current, at) => (at === index ? next : current)))
              }
              context={context}
              labels={labels}
              issuePath={`${issuePath}[${index}]`}
              issues={issues}
              depth={depth + 1}
            />
          </div>
        ))}
        <button
          type="button"
          className="text-xs underline"
          disabled={shape.maxItems !== null && items.length >= shape.maxItems}
          onClick={() => onChange([...items, defaultValueFor(shape.item)])}
        >
          {labels.addItemLabel}
        </button>
        <FieldMessages issues={issues} path={issuePath} />
      </div>
    );
  }

  if (shape.kind === "enum") {
    return (
      <div>
        <select
          className="rounded border border-border px-2 py-1 text-sm"
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">{labels.chooseOptionLabel}</option>
          {shape.values.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        <FieldMessages issues={issues} path={issuePath} />
      </div>
    );
  }

  if (shape.kind === "number") {
    return (
      <div>
        <input
          type="number"
          step={shape.integer ? 1 : "any"}
          className="w-32 rounded border border-border px-2 py-1 text-sm"
          value={typeof value === "number" ? value : ""}
          onChange={(event) =>
            onChange(event.target.value === "" ? "" : Number(event.target.value))
          }
        />
        <FieldMessages issues={issues} path={issuePath} />
      </div>
    );
  }

  if (shape.kind === "boolean") {
    return (
      <div>
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
        />
        <FieldMessages issues={issues} path={issuePath} />
      </div>
    );
  }

  if (shape.kind === "string") {
    if (fieldName && TARGET_FIELDS.has(fieldName) && context.stepIds.length > 0) {
      const targets = targetOptionsFor(context.stepIds);
      return (
        <div>
          <select
            className="rounded border border-border px-2 py-1 text-sm"
            value={typeof value === "string" ? value : ""}
            onChange={(event) =>
              onChange(event.target.value === "" ? undefined : event.target.value)
            }
          >
            <option value="">
              {props.required ? labels.chooseOptionLabel : labels.followingStepOptionLabel}
            </option>
            {targets.map((target) => (
              <option key={target} value={target}>
                {target}
              </option>
            ))}
          </select>
          <FieldMessages issues={issues} path={issuePath} />
        </div>
      );
    }
    return (
      <div>
        <input
          className="w-full rounded border border-border px-2 py-1 text-sm"
          value={typeof value === "string" ? value : valueToText(value)}
          placeholder={typeof schema.pattern === "string" ? schema.pattern : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
        <FieldMessages issues={issues} path={issuePath} />
      </div>
    );
  }

  if (shape.kind === "union") {
    const units = durationUnits(schema);
    if (units) {
      return (
        <DurationEditor
          units={units}
          value={value}
          onChange={onChange}
          labels={labels}
          issuePath={issuePath}
          issues={issues}
        />
      );
    }
    const scalarsOnly = shape.branches.every((branch) => {
      const kind = readSchema(branch).kind;
      return kind === "string" || kind === "number" || kind === "boolean";
    });
    if (scalarsOnly) {
      return (
        <div>
          <input
            className="w-full rounded border border-border px-2 py-1 text-sm"
            value={valueToText(value)}
            onChange={(event) => onChange(coerceScalar(event.target.value))}
          />
          <p className="text-xs text-muted-foreground">{labels.scalarInputHint}</p>
          <FieldMessages issues={issues} path={issuePath} />
        </div>
      );
    }
  }

  return (
    <JsonValueEditor
      value={value}
      onChange={onChange}
      labels={labels}
      issuePath={issuePath}
      issues={issues}
    />
  );
}

/* -------------------------------------------------------------------------------------------------
 * Object fields, records, durations, JSON fallback
 * ---------------------------------------------------------------------------------------------- */

function withField(
  object: Record<string, unknown>,
  name: string,
  next: unknown,
  required: boolean,
): Record<string, unknown> {
  // An empty optional scalar is "not set", not an empty string the server would reject: drop the key.
  const optionalText = !required && (next === "" || next === undefined);
  if (optionalText) {
    const { [name]: _removed, ...rest } = object;
    return rest;
  }
  return { ...object, [name]: next };
}

function RecordEditor({
  value,
  valueSchema,
  onChange,
  context,
  labels,
  issuePath,
  issues,
  depth,
}: Readonly<{
  value: Record<string, unknown>;
  valueSchema: JsonSchema;
  onChange: (value: unknown) => void;
  context: ParamEditorContext;
  labels: ParamEditorLabels;
  issuePath: string;
  issues: WorkflowValidationIssueDto[];
  depth: number;
}>) {
  const entries = Object.entries(value);
  const rename = (from: string, to: string) => {
    if (!to.trim() || (to !== from && Object.hasOwn(value, to))) return;
    const out: Record<string, unknown> = {};
    for (const [key, current] of entries) out[key === from ? to : key] = current;
    onChange(out);
  };
  const uniqueKey = () => {
    let index = entries.length + 1;
    while (Object.hasOwn(value, `key${index}`)) index += 1;
    return `key${index}`;
  };
  return (
    <div className="space-y-2">
      {entries.map(([key, current]) => (
        <div key={key} className="flex items-start gap-2">
          <RecordKeyInput initial={key} onCommit={(next) => rename(key, next)} />
          <div className="flex-1">
            <ParamEditor
              schema={valueSchema}
              value={current}
              onChange={(next) => onChange({ ...value, [key]: next })}
              context={context}
              labels={labels}
              issuePath={`${issuePath}.${key}`}
              issues={issues}
              depth={depth + 1}
            />
          </div>
          <button
            type="button"
            className="text-xs underline"
            onClick={() => {
              const { [key]: _removed, ...rest } = value;
              onChange(rest);
            }}
          >
            {labels.removeLabel}
          </button>
        </div>
      ))}
      <button
        type="button"
        className="text-xs underline"
        onClick={() => onChange({ ...value, [uniqueKey()]: defaultValueFor(valueSchema) })}
      >
        {labels.addEntryLabel}
      </button>
      <FieldMessages issues={issues} path={issuePath} />
    </div>
  );
}

/** The key of a map entry may be half-typed; the rename is committed on blur, not per keystroke. */
function RecordKeyInput({
  initial,
  onCommit,
}: Readonly<{ initial: string; onCommit: (value: string) => void }>) {
  const [text, setText] = useState(initial);
  return (
    <input
      className="w-40 rounded border border-border px-2 py-1 text-xs"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        if (text !== initial) onCommit(text);
      }}
    />
  );
}

function DurationEditor({
  units,
  value,
  onChange,
  labels,
  issuePath,
  issues,
}: Readonly<{
  units: string[];
  value: unknown;
  onChange: (value: unknown) => void;
  labels: ParamEditorLabels;
  issuePath: string;
  issues: WorkflowValidationIssueDto[];
}>) {
  const object = isJsonObject(value) ? value : {};
  const current = units.find((unit) => typeof object[unit] === "number") ?? units[0] ?? "seconds";
  const amount = typeof object[current] === "number" ? Number(object[current]) : 1;
  return (
    <div className="flex items-end gap-2">
      <label className="text-xs text-muted-foreground">
        <span className="block">{labels.amountLabel}</span>
        <input
          type="number"
          min={1}
          className="w-24 rounded border border-border px-2 py-1 text-sm"
          value={amount}
          onChange={(event) => onChange({ [current]: Number(event.target.value) })}
        />
      </label>
      <label className="text-xs text-muted-foreground">
        <span className="block">{labels.unitLabel}</span>
        <select
          className="rounded border border-border px-2 py-1 text-sm"
          value={current}
          onChange={(event) => onChange({ [event.target.value]: amount })}
        >
          {units.map((unit) => (
            <option key={unit} value={unit}>
              {unit}
            </option>
          ))}
        </select>
      </label>
      <div className="flex-1">
        <FieldMessages issues={issues} path={issuePath} />
      </div>
    </div>
  );
}

/** A JSON text field: the last resort for a shape the editor does not know. Invalid text is shown, never applied. */
function JsonValueEditor({
  value,
  onChange,
  labels,
  issuePath,
  issues,
}: Readonly<{
  value: unknown;
  onChange: (value: unknown) => void;
  labels: ParamEditorLabels;
  issuePath: string;
  issues: WorkflowValidationIssueDto[];
}>) {
  const [text, setText] = useState(valueToText(value));
  const [problem, setProblem] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  // Re-sync when the panel selects another step; an in-progress edit is not overwritten while the field has focus.
  useEffect(() => {
    if (focused) return;
    setText(valueToText(value));
    setProblem(null);
  }, [value, focused]);
  return (
    <div>
      <textarea
        className="h-20 w-full rounded border border-border px-2 py-1 font-mono text-xs"
        value={text}
        onFocus={() => setFocused(true)}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => {
          setFocused(false);
          try {
            onChange(text.trim() ? JSON.parse(text) : undefined);
            setProblem(null);
          } catch (cause) {
            setProblem(cause instanceof Error ? cause.message : labels.invalidJsonLabel);
          }
        }}
      />
      {problem ? <p className="text-xs text-destructive">{problem}</p> : null}
      <FieldMessages issues={issues} path={issuePath} />
    </div>
  );
}

/* -------------------------------------------------------------------------------------------------
 * Switch cases
 * ---------------------------------------------------------------------------------------------- */

function SwitchCasesEditor({
  cases,
  onChange,
  operators,
  stepIds,
  audiences,
  audienceFacts,
  labels,
  issuePath,
  issues,
}: Readonly<{
  cases: DraftSwitchCase[];
  onChange: (cases: DraftSwitchCase[]) => void;
  /** The operator names the manifest's switch schema publishes; never a client list. */
  operators: string[];
  stepIds: string[];
  audiences: AudienceOption[];
  audienceFacts: Array<{ audienceKey: string; fact: string }>;
  labels: ParamEditorLabels;
  issuePath: string;
  issues: WorkflowValidationIssueDto[];
}>) {
  const targets = targetOptionsFor(stepIds);
  const hasDefault = cases.some((entry) => entry.when === null);

  const update = (index: number, next: DraftSwitchCase) =>
    onChange(cases.map((entry, at) => (at === index ? next : entry)));
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= cases.length) return;
    const next = [...cases];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    onChange(next);
  };
  const setRows = (entry: DraftSwitchCase, rows: ConditionRow[]) =>
    ({ ...entry, when: conditionFromRows(rows) }) as DraftSwitchCase;

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{labels.switchCasesHint}</p>
      {cases.map((entry, index) => {
        const rows = entry.when === null ? [] : conditionRows(entry.when);
        return (
          <div
            key={`${entry.goto}:${entry.when === null ? "default" : JSON.stringify(entry.when)}`}
            className="rounded border border-border p-2"
          >
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-medium">
                {entry.when === null
                  ? labels.defaultCaseLabel
                  : fillWorkflowLabel(labels.caseLabelTemplate, { index: index + 1 })}
              </span>
              <span className="space-x-2 text-xs">
                <button type="button" className="underline" onClick={() => move(index, -1)}>
                  {labels.upLabel}
                </button>
                <button type="button" className="underline" onClick={() => move(index, 1)}>
                  {labels.downLabel}
                </button>
                <button
                  type="button"
                  className="underline"
                  onClick={() => onChange(cases.filter((_, at) => at !== index))}
                >
                  {labels.removeLabel}
                </button>
              </span>
            </div>

            {entry.when === null ? (
              <p className="text-xs text-muted-foreground">{labels.defaultCaseHint}</p>
            ) : (
              <div className="space-y-2">
                {Object.keys(entry.when).length === 0 ? (
                  <p className="text-xs text-destructive">{labels.emptyConditionHint}</p>
                ) : null}
                {rows.map((row, rowIndex) => {
                  const operatorOptions = [...new Set(["value", ...operators, row.operator])];
                  return (
                    <div
                      key={`${row.path}:${row.operator}:${row.text}`}
                      className="flex flex-wrap items-end gap-2"
                    >
                      <label className="text-xs text-muted-foreground">
                        <span className="block">{labels.factPathLabel}</span>
                        <input
                          className="w-44 rounded border border-border px-2 py-1 text-xs"
                          value={row.path}
                          placeholder={labels.factPathPlaceholder}
                          onChange={(event) => {
                            const next = [...rows];
                            next[rowIndex] = { ...row, path: event.target.value };
                            update(index, setRows(entry, next));
                          }}
                        />
                      </label>
                      <label className="text-xs text-muted-foreground">
                        <span className="block">{labels.operatorLabel}</span>
                        <select
                          className="rounded border border-border px-2 py-1 text-xs"
                          value={row.operator}
                          onChange={(event) => {
                            const next = [...rows];
                            next[rowIndex] = setConditionOperator(row, event.target.value);
                            update(index, setRows(entry, next));
                          }}
                        >
                          {operatorOptions.map((operator) => (
                            <option key={operator} value={operator}>
                              {operator}
                            </option>
                          ))}
                        </select>
                      </label>
                      {row.operator === "exists" ? (
                        <label className="text-xs text-muted-foreground">
                          <span className="block">{labels.valueLabel}</span>
                          <select
                            className="rounded border border-border px-2 py-1 text-xs"
                            value={row.text === "false" ? "false" : "true"}
                            onChange={(event) => {
                              const next = [...rows];
                              next[rowIndex] = { ...row, text: event.target.value };
                              update(index, setRows(entry, next));
                            }}
                          >
                            <option value="true">{labels.booleanTrueLabel}</option>
                            <option value="false">{labels.booleanFalseLabel}</option>
                          </select>
                        </label>
                      ) : row.operator === "in" ||
                        row.operator === "operators" ||
                        row.operator === "json" ? (
                        <label className="text-xs text-muted-foreground">
                          <span className="block">
                            {row.operator === "in"
                              ? labels.valueJsonArrayLabel
                              : labels.valueJsonObjectLabel}
                          </span>
                          <input
                            className="w-64 rounded border border-border px-2 py-1 font-mono text-xs"
                            value={row.text}
                            onChange={(event) => {
                              const next = [...rows];
                              next[rowIndex] = { ...row, text: event.target.value };
                              update(index, setRows(entry, next));
                            }}
                          />
                        </label>
                      ) : (
                        <>
                          <label className="text-xs text-muted-foreground">
                            <span className="block">{labels.valueLabel}</span>
                            <input
                              className="w-40 rounded border border-border px-2 py-1 text-xs"
                              value={row.text}
                              onChange={(event) => {
                                const next = [...rows];
                                next[rowIndex] = { ...row, text: event.target.value };
                                update(index, setRows(entry, next));
                              }}
                            />
                          </label>
                          <label className="text-xs text-muted-foreground">
                            <span className="block">{labels.valueTypeLabel}</span>
                            <select
                              className="rounded border border-border px-2 py-1 text-xs"
                              value={row.valueType}
                              onChange={(event) => {
                                const next = [...rows];
                                next[rowIndex] = {
                                  ...row,
                                  valueType: event.target.value as ConditionRow["valueType"],
                                };
                                update(index, setRows(entry, next));
                              }}
                            >
                              <option value="string">{labels.valueTypeTextLabel}</option>
                              <option value="number">{labels.valueTypeNumberLabel}</option>
                              <option value="boolean">{labels.valueTypeBooleanLabel}</option>
                            </select>
                          </label>
                        </>
                      )}
                      <button
                        type="button"
                        className="text-xs underline"
                        onClick={() => {
                          update(
                            index,
                            setRows(
                              entry,
                              rows.filter((_, at) => at !== rowIndex),
                            ),
                          );
                        }}
                      >
                        {labels.removeLabel}
                      </button>
                    </div>
                  );
                })}
                <div className="flex flex-wrap items-end gap-2">
                  <button
                    type="button"
                    className="text-xs underline"
                    onClick={() =>
                      update(
                        index,
                        setRows(entry, [
                          ...rows,
                          { path: "", operator: "value", text: "", valueType: "string", raw: "" },
                        ]),
                      )
                    }
                  >
                    {labels.addConditionLabel}
                  </button>
                  <AudienceShortcut
                    audiences={audiences}
                    audienceFacts={audienceFacts}
                    labels={labels}
                    onAdd={(condition) =>
                      update(index, {
                        ...entry,
                        when: { ...(entry.when ?? {}), ...condition },
                      })
                    }
                  />
                </div>
              </div>
            )}

            <label className="mt-2 block text-xs font-medium">
              {labels.gotoLabel}
              <select
                className="ml-2 rounded border border-border px-2 py-1 text-xs"
                value={entry.goto}
                onChange={(event) => update(index, { ...entry, goto: event.target.value })}
              >
                {targets.map((target) => (
                  <option key={target} value={target}>
                    {target}
                  </option>
                ))}
              </select>
            </label>
          </div>
        );
      })}

      <div className="space-x-3">
        <button
          type="button"
          className="text-xs underline"
          onClick={() => onChange(addSwitchCase(cases, { when: {}, goto: END_TARGET }))}
        >
          {labels.addCaseLabel}
        </button>
        <button
          type="button"
          className="text-xs underline disabled:opacity-40"
          disabled={hasDefault}
          onClick={() => onChange(addSwitchCase(cases, { when: null, goto: END_TARGET }))}
        >
          {labels.addDefaultCaseLabel}
        </button>
      </div>
      <FieldMessages issues={issues} path={issuePath} />
    </div>
  );
}

/**
 * The audience picker for a switch branch.
 *
 * It offers the real audience list, but it can only add a test for an audience a `resolve` step already reads — the
 * condition is `<fact>.member === true`, the runner's own switch scope. Choosing an audience with no resolve step is
 * refused with the step to add, because a branch over a fact that does not exist can never match.
 */
function AudienceShortcut({
  audiences,
  audienceFacts,
  labels,
  onAdd,
}: Readonly<{
  audiences: AudienceOption[];
  audienceFacts: Array<{ audienceKey: string; fact: string }>;
  labels: ParamEditorLabels;
  onAdd: (condition: Record<string, unknown>) => void;
}>) {
  const [audience, setAudience] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-wrap items-end gap-2">
      <select
        className="rounded border border-border px-2 py-1 text-xs"
        value={audience}
        onChange={(event) => setAudience(event.target.value)}
      >
        <option value="">{labels.chooseAudienceOptionLabel}</option>
        {audiences.map((option) => (
          <option key={option.key} value={option.key}>
            {option.key}
            {option.status === "active" ? "" : ` (${option.status})`}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="text-xs underline"
        onClick={() => {
          const fact = audienceFacts.find((entry) => entry.audienceKey === audience);
          if (!fact) {
            setNotice(
              fillWorkflowLabel(labels.audienceNoResolveTemplate, {
                audience: audience || labels.thatAudienceLabel,
              }),
            );
            return;
          }
          setNotice(null);
          onAdd(audienceCondition(fact.fact));
        }}
      >
        {labels.addAudienceTestLabel}
      </button>
      {notice ? <span className="text-xs text-destructive">{notice}</span> : null}
    </span>
  );
}

/* -------------------------------------------------------------------------------------------------
 * Nested steps (foreach.steps)
 * ---------------------------------------------------------------------------------------------- */

function NestedStepList({
  branches,
  items,
  onChange,
  labels,
  issuePath,
  issues,
  maxItems,
}: Readonly<{
  branches: StepBranch[];
  items: unknown[];
  onChange: (value: unknown[]) => void;
  labels: ParamEditorLabels;
  issuePath: string;
  issues: WorkflowValidationIssueDto[];
  maxItems: number | null;
}>) {
  const kinds = branches.map((branch) => branch.kind);
  const branchFor = (kind: string) =>
    branches.find((branch) => branch.kind === kind) ?? branches[0];
  const uniqueId = () => {
    const taken = new Set(
      items.flatMap((item) => (isJsonObject(item) && typeof item.id === "string" ? [item.id] : [])),
    );
    if (!taken.has("step")) return "step";
    let index = 2;
    while (taken.has(`step-${index}`)) index += 1;
    return `step-${index}`;
  };
  const update = (index: number, next: Record<string, unknown>) =>
    onChange(items.map((item, at) => (at === index ? next : item)));

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {fillWorkflowLabel(labels.nestedStepsHintTemplate, { kinds: kinds.join(" / ") })}
      </p>
      {items.map((item, index) => {
        const step = isJsonObject(item) ? item : {};
        const kind = typeof step.kind === "string" ? step.kind : (kinds[0] ?? "");
        const branch = branchFor(kind);
        return (
          <div
            key={typeof step.id === "string" ? step.id : `nested-${index}`}
            className="rounded border border-border p-2"
          >
            <div className="mb-1 flex flex-wrap items-end gap-2">
              <label className="text-xs text-muted-foreground">
                <span className="block">{labels.stepIdLabel}</span>
                <input
                  className="w-32 rounded border border-border px-2 py-1 text-xs"
                  value={typeof step.id === "string" ? step.id : ""}
                  onChange={(event) => update(index, { ...step, id: event.target.value })}
                />
              </label>
              <label className="text-xs text-muted-foreground">
                <span className="block">{labels.stepKindFieldLabel}</span>
                <select
                  className="rounded border border-border px-2 py-1 text-xs"
                  value={kind}
                  onChange={(event) => {
                    const nextBranch = branchFor(event.target.value);
                    update(index, {
                      ...step,
                      kind: event.target.value,
                      params: defaultValueFor(nextBranch?.params) ?? {},
                    });
                  }}
                >
                  {kinds.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
              <span className="space-x-2 text-xs">
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    if (index === 0) return;
                    const next = [...items];
                    const [moved] = next.splice(index, 1);
                    if (moved !== undefined) next.splice(index - 1, 0, moved);
                    onChange(next);
                  }}
                >
                  {labels.upLabel}
                </button>
                <button
                  type="button"
                  className="underline"
                  onClick={() => {
                    if (index >= items.length - 1) return;
                    const next = [...items];
                    const [moved] = next.splice(index, 1);
                    if (moved !== undefined) next.splice(index + 1, 0, moved);
                    onChange(next);
                  }}
                >
                  {labels.downLabel}
                </button>
                <button
                  type="button"
                  className="underline"
                  onClick={() => onChange(items.filter((_, at) => at !== index))}
                >
                  {labels.removeLabel}
                </button>
              </span>
            </div>
            {branch ? (
              <ParamEditor
                schema={branch.params}
                value={step.params}
                onChange={(next) => update(index, { ...step, params: next })}
                context={{ stepIds: [], audiences: [], audienceFacts: [] }}
                labels={labels}
                issuePath={`${issuePath}[${index}].params`}
                issues={issues}
                depth={1}
              />
            ) : null}
          </div>
        );
      })}
      <button
        type="button"
        className="text-xs underline"
        disabled={maxItems !== null && items.length >= maxItems}
        onClick={() => {
          const branch = branches[0];
          if (!branch) return;
          onChange([
            ...items,
            { id: uniqueId(), kind: branch.kind, params: defaultValueFor(branch.params) },
          ]);
        }}
      >
        {labels.addNestedStepLabel}
      </button>
      <FieldMessages issues={issues} path={issuePath} />
    </div>
  );
}
