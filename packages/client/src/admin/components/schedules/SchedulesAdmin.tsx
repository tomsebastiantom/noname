import { useActions, useStateValue } from "@json-render/react";
import { PERMISSIONS } from "@noname/auth";
import type { ScheduleViewDto } from "@noname/contracts";
import { useState } from "react";
import { SCHEDULE_ERROR_CODES, type ScheduleNotice } from "../../../core/actions/schedules";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import { manifestAllowsPermission, useAdminManifest } from "../../../platform/admin-manifest";
import { AdminListState } from "../shared/AdminListState";
import { DataTable } from "../shared/DataTable";

/**
 * Schedules panel — scheduled work the platform can do, and when it does it.
 *
 * A catalog component: it renders `$state` written by action handlers and never calls `fetch` itself
 * (spec-driven-ui checklist). The definitions listed in the create form come from the server, which reads them from
 * `definitions.ts` — so the picker can only ever offer behaviour that exists in code.
 */
export type ScheduleView = ScheduleViewDto;

type Definition = { name: string; description: string; defaultPattern: string };

export type SchedulesAdminProps = import("@noname/catalog").AdminComponentProps<"SchedulesAdmin">;

function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function noticeText(props: SchedulesAdminProps, notice: ScheduleNotice): string {
  switch (notice.kind) {
    case "ran":
      return filled(notice.dryRun ? props.runDryNoticeTemplate : props.runLiveNoticeTemplate, {
        name: notice.name,
        items: notice.items,
      });
    case "paused":
      return filled(notice.paused ? props.pausedNoticeTemplate : props.resumedNoticeTemplate, {
        name: notice.name,
      });
    case "rescheduled":
      return filled(props.rescheduledNoticeTemplate, { pattern: notice.pattern });
    case "dryRunChanged":
      return notice.dryRun ? props.dryRunEnabledNotice : props.dryRunDisabledNotice;
    case "scheduled":
      return filled(props.scheduledNoticeTemplate, {
        definition: notice.definition,
        pattern: notice.pattern,
      });
    case "deleted":
      return props.scheduleRemovedNotice;
  }
}

function errorText(props: SchedulesAdminProps, error: string | null): string | null {
  switch (error) {
    case null:
      return null;
    case SCHEDULE_ERROR_CODES.load:
      return props.loadFailedMessage;
    case SCHEDULE_ERROR_CODES.run:
      return props.runFailedMessage;
    case SCHEDULE_ERROR_CODES.pause:
      return props.pauseFailedMessage;
    case SCHEDULE_ERROR_CODES.pattern:
      return props.patternChangeFailedMessage;
    case SCHEDULE_ERROR_CODES.dryRun:
      return props.dryRunChangeFailedMessage;
    case SCHEDULE_ERROR_CODES.create:
      return props.createFailedMessage;
    case SCHEDULE_ERROR_CODES.delete:
      return props.deleteFailedMessage;
    default:
      return error;
  }
}

function lastRunSummary(props: SchedulesAdminProps, lastRun: ScheduleView["lastRun"]): string {
  if (!lastRun) return props.lastRunNeverLabel;
  return `${lastRun.status} · ${lastRun.items ?? 0} ${props.itemCountLabel} · ${lastRun.dryRun ? props.lastRunDryLabel : props.lastRunLiveLabel}`;
}

export function SchedulesAdmin({ props }: Readonly<ComponentCtx<SchedulesAdminProps>>) {
  const { execute } = useActions();
  const adminManifest = useAdminManifest();
  const canManagePlatform = manifestAllowsPermission(
    adminManifest.manifest,
    PERMISSIONS.RELEASES_PLATFORM_WRITE,
  );
  const data = useStateValue(ADMIN_STATE.schedules.list) as {
    items?: ScheduleView[];
    nextCursor?: string | null;
    pageCursors?: Array<string | null>;
    definitions?: Definition[];
  } | null;
  const loading = useStateValue(ADMIN_STATE.schedules.loading) as boolean | null;
  const error = errorText(props, useStateValue(ADMIN_STATE.schedules.error) as string | null);
  const listError = errorText(
    props,
    useStateValue(ADMIN_STATE.schedules.listError) as string | null,
  );
  const notice = useStateValue(ADMIN_STATE.schedules.notice) as ScheduleNotice | null;

  const [definition, setDefinition] = useState("");
  const [pattern, setPattern] = useState("");
  const [label, setLabel] = useState("");

  const run = (action: string, params?: Record<string, unknown>) =>
    void execute({ action, ...(params ? { params } : {}) });
  const displayNotice = notice ? noticeText(props, notice) : null;

  const schedules = data?.items ?? [];
  const definitions = data?.definitions ?? [];
  const nextCursor = data?.nextCursor ?? null;
  const hasPreviousPage = (data?.pageCursors?.length ?? 1) > 1;
  const pager = (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <button
        type="button"
        className="underline disabled:opacity-40"
        disabled={Boolean(loading) || !hasPreviousPage}
        onClick={() => run("previousSchedulePage")}
      >
        {props.previousPageLabel}
      </button>
      <button
        type="button"
        className="underline disabled:opacity-40"
        disabled={Boolean(loading) || !nextCursor}
        onClick={() => run("nextSchedulePage")}
      >
        {props.nextPageLabel}
      </button>
    </div>
  );

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-lg font-semibold">{props.title}</h1>
        <p className="text-sm text-muted-foreground">{props.description}</p>
      </header>

      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canManagePlatform) return;
          if (!definition || !pattern) return;
          run("createSchedule", {
            definition,
            pattern,
            ...(label.trim() ? { label: label.trim() } : {}),
          });
          setPattern("");
          setLabel("");
        }}
      >
        {canManagePlatform ? (
          <>
            <label className="text-sm">
              <span className="block text-muted-foreground">{props.definitionLabel}</span>
              <select
                className="rounded border border-border px-2 py-1"
                value={definition}
                onChange={(event) => {
                  setDefinition(event.target.value);
                  const chosen = definitions.find((item) => item.name === event.target.value);
                  if (chosen && !pattern) setPattern(chosen.defaultPattern);
                }}
              >
                <option value="">{props.definitionPlaceholder}</option>
                {definitions.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="block text-muted-foreground">{props.cronLabel}</span>
              <input
                className="rounded border border-border px-2 py-1"
                value={pattern}
                onChange={(event) => setPattern(event.target.value)}
                placeholder={props.cronPlaceholder}
              />
            </label>
            <label className="text-sm">
              <span className="block text-muted-foreground">{props.scheduleLabelLabel}</span>
              <input
                className="rounded border border-border px-2 py-1"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={props.scheduleLabelPlaceholder}
              />
            </label>
            <button type="submit" className="rounded border border-border px-3 py-1 text-sm">
              {props.createLabel}
            </button>
          </>
        ) : null}
        <button type="button" className="text-sm underline" onClick={() => run("loadSchedules")}>
          {loading ? props.refreshingLabel : props.refreshLabel}
        </button>
      </form>

      {definition ? (
        <p className="text-xs text-muted-foreground">
          {definitions.find((item) => item.name === definition)?.description}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">{props.definitionHint}</p>
      )}

      {displayNotice ? <p className="text-sm text-muted-foreground">{displayNotice}</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <AdminListState
        loading={Boolean(loading)}
        error={listError}
        itemCount={schedules.length}
        loadingLabel={props.loadingLabel}
        retryLabel={props.retryLabel}
        onRetry={() => run("loadSchedules")}
        emptyMessage={props.emptyLabel}
        pagination={pager}
      >
        <DataTable
          rows={schedules}
          rowKey={(schedule) => schedule.id}
          columns={[
            {
              key: "definition",
              header: props.definitionColumnHeader,
              cell: (schedule) => (
                <span className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">{schedule.definition}</span>
                  {schedule.label ? (
                    <span className="text-xs text-muted-foreground">{schedule.label}</span>
                  ) : null}
                  {!schedule.available ? (
                    <span className="text-xs text-destructive">{props.noHandlerLabel}</span>
                  ) : null}
                </span>
              ),
            },
            {
              key: "pattern",
              header: props.patternColumnHeader,
              cell: (schedule) =>
                canManagePlatform ? (
                  <input
                    className="w-28 rounded border border-border px-1 py-0.5 text-xs"
                    defaultValue={schedule.pattern}
                    onBlur={(event) => {
                      const next = event.target.value.trim();
                      if (next && next !== schedule.pattern) {
                        run("setSchedulePattern", { id: schedule.id, pattern: next });
                      }
                    }}
                  />
                ) : (
                  schedule.pattern
                ),
            },
            {
              key: "state",
              header: props.stateColumnHeader,
              cell: (schedule) => (
                <span className="text-xs">
                  {schedule.paused ? props.pausedLabel : props.activeLabel}
                  {schedule.dryRun ? ` \u00b7 ${props.dryRunIndicatorLabel}` : ""}
                </span>
              ),
            },
            {
              key: "lastRun",
              header: props.lastRunColumnHeader,
              cell: (schedule) => (
                <span className="text-xs text-muted-foreground">
                  {lastRunSummary(props, schedule.lastRun)}
                </span>
              ),
            },
            {
              key: "actions",
              header: props.actionsColumnHeader,
              cell: (schedule) =>
                canManagePlatform ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={() => run("runSchedule", { id: schedule.id })}
                    >
                      {props.runNowLabel}
                    </button>
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={() =>
                        run("pauseSchedule", { id: schedule.id, paused: !schedule.paused })
                      }
                    >
                      {schedule.paused ? props.resumeLabel : props.pauseLabel}
                    </button>
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={() =>
                        run("setScheduleDryRun", { id: schedule.id, dryRun: !schedule.dryRun })
                      }
                    >
                      {schedule.dryRun ? props.goLiveLabel : props.dryRunLabel}
                    </button>
                    <button
                      type="button"
                      className="text-xs underline"
                      onClick={() =>
                        run("deleteSchedule", {
                          id: schedule.id,
                          confirmMessage: props.deleteConfirmMessage,
                        })
                      }
                    >
                      {props.deleteLabel}
                    </button>
                  </div>
                ) : null,
            },
          ]}
        />
      </AdminListState>
    </section>
  );
}
