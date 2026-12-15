import { useActions, useStateValue } from "@json-render/react";
import type { AdminStatusLevel } from "@noname/contracts";
import type { MouseEvent } from "react";
import { ADMIN_STATE } from "../../../core/admin-state";
import type { ComponentCtx } from "../../../core/components/types";
import type { AdminOverviewData } from "../../../core/overview-model";
import { navigateApp } from "../../../platform/app-navigation";
import { isPlatformPath } from "../../../platform-routes";

function adminHomeLinkProps(href: string): { href: string; onClick?: (e: MouseEvent) => void } {
  const spa =
    href.startsWith("/") &&
    !href.startsWith("//") &&
    isPlatformPath(href) &&
    !href.startsWith("/login");
  if (!spa) return { href };
  return {
    href,
    onClick: (e: MouseEvent) => {
      e.preventDefault();
      navigateApp(href);
    },
  };
}

const LEVEL_DOT: Record<AdminStatusLevel, string> = {
  ok: "bg-emerald-500",
  degraded: "bg-amber-500",
  down: "bg-destructive",
};

const LEVEL_BADGE: Record<AdminStatusLevel, string> = {
  ok: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  degraded: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  down: "border-destructive/40 bg-destructive/10 text-destructive",
};

const UNKNOWN_BADGE = "border-border bg-muted text-muted-foreground";

function formatInstant(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
    date,
  );
}

type AdminHomeProps = import("@noname/catalog").AdminComponentProps<"AdminHome">;

export function AdminHome({ props }: ComponentCtx<AdminHomeProps>) {
  const { execute } = useActions();
  const data = (useStateValue(ADMIN_STATE.overview.data) as AdminOverviewData | null) ?? null;
  const loading = (useStateValue(ADMIN_STATE.overview.loading) as boolean | null) ?? false;
  const error = (useStateValue(ADMIN_STATE.overview.error) as string | null) ?? null;

  // `links` arrives already filtered by the permission projection; the component renders what it was given.
  const links = props.links.map((link) => ({
    href: link.href,
    label: props.linksConfig[link.id]?.label ?? link.id,
    description: props.linksConfig[link.id]?.description ?? "",
  }));

  const refresh = () => {
    void execute({ action: "loadAdminOverview" });
  };

  function statusLabel(status: AdminStatusLevel | null): string {
    switch (status) {
      case "ok":
        return props.statusOkLabel;
      case "degraded":
        return props.statusDegradedLabel;
      case "down":
        return props.statusDownLabel;
      default:
        return props.statusUnknownLabel;
    }
  }

  if (!data) {
    return (
      <div className="max-w-4xl">
        {error ? (
          <div
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-4"
          >
            <p className="text-sm text-destructive">{props.errorLabel}</p>
            <p className="mt-1 text-xs text-muted-foreground">{error}</p>
            <button
              type="button"
              onClick={refresh}
              className="mt-3 rounded-md border px-3 py-1.5 text-sm hover:bg-muted/40"
            >
              {props.retryLabel}
            </button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{props.loadingLabel}</p>
        )}
      </div>
    );
  }

  const statusLevel = data.status?.status ?? null;
  const setupVisible = data.setupState === "ok" && data.setup.some((item) => item.done === false);

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {loading ? (
          <p className="text-sm text-muted-foreground">{props.refreshingLabel}</p>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted/40 disabled:opacity-50"
        >
          {loading ? props.refreshingLabel : props.refreshLabel}
        </button>
      </div>

      {data.partialError || error ? (
        <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
          <p className="text-sm text-destructive">{props.errorLabel}</p>
          {error ? <p className="mt-1 text-xs text-muted-foreground">{error}</p> : null}
          <button
            type="button"
            onClick={refresh}
            className="mt-2 rounded-md border px-3 py-1 text-sm hover:bg-muted/40"
          >
            {props.retryLabel}
          </button>
        </div>
      ) : null}

      <section>
        <div className="mb-3">
          <h2 className="font-medium">{props.attentionTitle}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{props.attentionDescription}</p>
        </div>
        {data.attentionState === "unavailable" ? (
          <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
            {props.attentionUnavailableLabel}
          </p>
        ) : data.attentionState === "error" ? (
          <p className="rounded-lg border bg-card p-4 text-sm text-destructive">
            {props.attentionErrorLabel}
          </p>
        ) : data.attention.length === 0 ? (
          <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
            {props.attentionEmptyLabel}
          </p>
        ) : (
          <ul className="space-y-2">
            {data.attention.map((item) => {
              const label = props.itemLabels[item.id] ?? {
                label: item.id,
                description: "",
              };
              return (
                <li key={item.id}>
                  <a
                    {...adminHomeLinkProps(item.href)}
                    className="flex items-start justify-between gap-4 rounded-lg border bg-card p-4 shadow-sm transition-colors hover:bg-muted/40"
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 font-medium">
                        <span className="rounded-full border px-2 py-0.5 text-xs tabular-nums">
                          {item.count}
                          {item.hasMore ? "+" : null}
                        </span>
                        {label.label}
                      </span>
                      <span className="mt-1 block text-sm text-muted-foreground">
                        {label.description}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm text-muted-foreground">
                      {props.itemOpenLabel}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {setupVisible ? (
        <section>
          <div className="mb-3">
            <h2 className="font-medium">{props.setupTitle}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{props.setupDescription}</p>
          </div>
          <ul className="space-y-2">
            {data.setup.map((item) => {
              const label = props.setupItemLabels[item.id] ?? {
                label: item.id,
                description: "",
              };
              return (
                <li key={item.id}>
                  <a
                    {...adminHomeLinkProps(item.href)}
                    className="flex items-start justify-between gap-4 rounded-lg border bg-card p-4 shadow-sm transition-colors hover:bg-muted/40"
                  >
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 font-medium">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-xs ${
                            item.done
                              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              : ""
                          }`}
                        >
                          {item.done ? props.setupDoneLabel : props.setupTodoLabel}
                        </span>
                        {label.label}
                      </span>
                      <span className="mt-1 block text-sm text-muted-foreground">
                        {label.description}
                      </span>
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {data.metricsState === "ok" && data.metrics.length > 0 ? (
        <section>
          <div className="mb-3">
            <h2 className="font-medium">{props.metricsTitle}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{props.metricsDescription}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {data.metrics.map((metric) => (
              <a
                key={metric.id}
                {...adminHomeLinkProps(metric.href)}
                className="block rounded-lg border bg-card p-4 shadow-sm transition-colors hover:bg-muted/40"
              >
                <span className="block text-xs text-muted-foreground">
                  {props.metricLabels[metric.id]?.label ?? metric.id}
                </span>
                <span className="mt-1 block text-2xl font-semibold tabular-nums">
                  {metric.value}
                </span>
              </a>
            ))}
          </div>
        </section>
      ) : null}

      {data.activityState === "ok" ? (
        <section>
          <div className="mb-3">
            <h2 className="font-medium">{props.activityTitle}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{props.activityDescription}</p>
          </div>
          {data.activity.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
              {props.activityEmptyLabel}
            </p>
          ) : (
            <ul className="divide-y rounded-lg border bg-card shadow-sm">
              {data.activity.map((event) => (
                <li
                  key={event.id}
                  className="flex flex-wrap items-baseline gap-x-2 gap-y-1 p-3 text-sm"
                >
                  <span className="font-medium break-all">{event.action}</span>
                  <span className="text-muted-foreground break-all">
                    {event.actorType}
                    {event.actorId ? `:${event.actorId}` : ""}
                  </span>
                  <span className="text-muted-foreground break-all">{event.subjectType}</span>
                  <span className="text-muted-foreground break-all">{event.subjectId}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {formatInstant(event.at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {data.notificationsState === "ok" ? (
        <section>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-medium">{props.notificationsTitle}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{props.notificationsDescription}</p>
            </div>
            <a
              {...adminHomeLinkProps("/account/notifications")}
              className="text-sm text-muted-foreground underline hover:text-foreground"
            >
              {props.notificationsOpenLabel}
            </a>
          </div>
          <div className="mb-2 text-xs text-muted-foreground">
            {data.notifications.unread > 0
              ? props.notificationsUnreadTemplate.replace(
                  "{count}",
                  String(data.notifications.unread),
                )
              : props.notificationsAllReadLabel}
          </div>
          {data.notifications.items.length === 0 ? (
            <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
              {props.notificationsEmptyLabel}
            </p>
          ) : (
            <ul className="space-y-2">
              {data.notifications.items.map((item) => (
                <li key={item.id} className="rounded-lg border bg-card p-4 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="font-medium">{item.title}</p>
                    {item.read ? null : (
                      <span className="rounded-full border px-2 py-0.5 text-xs">
                        {props.notificationsUnreadItemLabel}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{item.body}</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {formatInstant(item.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {data.scheduledState === "ok" || data.backlogState === "ok" ? (
        <section>
          <div className="mb-3">
            <h2 className="font-medium">{props.scheduledTitle}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{props.scheduledDescription}</p>
          </div>
          {data.scheduledState === "ok" ? (
            data.scheduled.length === 0 ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                {props.scheduledEmptyLabel}
              </p>
            ) : (
              <ul className="mb-4 space-y-2">
                {data.scheduled.map((send) => (
                  <li key={send.id} className="rounded-lg border bg-card p-4 shadow-sm">
                    <dl className="grid gap-2 text-sm sm:grid-cols-3">
                      <div>
                        <dt className="text-xs text-muted-foreground">{props.scheduledAtLabel}</dt>
                        <dd className="mt-0.5 font-medium">{formatInstant(send.deliverAt)}</dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted-foreground">{props.scheduledToLabel}</dt>
                        <dd className="mt-0.5 break-all">
                          {send.to ?? props.scheduledUnknownTargetLabel}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs text-muted-foreground">
                          {props.scheduledTriggerLabel}
                        </dt>
                        <dd className="mt-0.5 break-all">
                          {send.trigger ?? props.scheduledUnknownTriggerLabel}
                        </dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
            )
          ) : null}
          {data.backlogState === "ok" && data.backlog ? (
            <div>
              <h3 className="font-medium">{props.backlogTitle}</h3>
              <p className="mb-2 mt-1 text-sm text-muted-foreground">{props.backlogDescription}</p>
              {data.backlog.waiting === 0 ? (
                <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                  {props.backlogEmptyLabel}
                </p>
              ) : (
                <dl className="grid gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border bg-card p-3">
                    <dt className="text-xs text-muted-foreground">{props.backlogWaitingLabel}</dt>
                    <dd className="mt-1 text-xl font-semibold tabular-nums">
                      {data.backlog.waiting}
                    </dd>
                  </div>
                  <div className="rounded-lg border bg-card p-3">
                    <dt className="text-xs text-muted-foreground">{props.backlogDueLabel}</dt>
                    <dd className="mt-1 text-xl font-semibold tabular-nums">{data.backlog.due}</dd>
                  </div>
                  <div className="rounded-lg border bg-card p-3">
                    <dt className="text-xs text-muted-foreground">{props.backlogParkedLabel}</dt>
                    <dd className="mt-1 text-xl font-semibold tabular-nums">
                      {data.backlog.parkedOnChild}
                    </dd>
                  </div>
                  {data.backlog.oldestWaitingAt ? (
                    <div className="rounded-lg border bg-card p-3">
                      <dt className="text-xs text-muted-foreground">{props.backlogOldestLabel}</dt>
                      <dd className="mt-1 text-sm font-medium">
                        {formatInstant(data.backlog.oldestWaitingAt)}
                      </dd>
                    </div>
                  ) : null}
                </dl>
              )}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="rounded-lg border bg-card p-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-medium">{props.statusTitle}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{props.statusDescription}</p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
              statusLevel ? LEVEL_BADGE[statusLevel] : UNKNOWN_BADGE
            }`}
          >
            {statusLevel ? (
              <span className={`h-2 w-2 rounded-full ${LEVEL_DOT[statusLevel]}`} />
            ) : null}
            {statusLabel(statusLevel)}
          </span>
        </div>
        {data.status ? (
          <>
            <div className="mt-3 flex flex-wrap gap-2">
              {data.status.components.map((component) => (
                <span
                  key={component.key}
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs"
                >
                  <span className={`h-2 w-2 rounded-full ${LEVEL_DOT[component.status]}`} />
                  {props.statusComponents[component.key] ?? component.key}
                </span>
              ))}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">
              {props.statusCheckedLabel}: {formatInstant(data.status.checkedAt)}
            </p>
          </>
        ) : null}
      </section>

      <section>
        <div className="mb-3">
          <h2 className="font-medium">{props.linksTitle}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{props.linksDescription}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {links.map((link) => (
            <a
              key={link.href}
              {...adminHomeLinkProps(link.href)}
              className="rounded-lg border bg-card p-4 shadow-sm transition-colors hover:bg-muted/40"
            >
              <p className="font-medium">{link.label}</p>
              <p className="mt-1 text-sm text-muted-foreground">{link.description}</p>
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}
