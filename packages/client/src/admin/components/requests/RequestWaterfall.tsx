import type { AdminComponentProps } from "@noname/catalog";
import {
  isObservabilitySessionId,
  STORED_SPAN_ATTRIBUTE_KEYS,
  type RequestOutcome,
  type RequestSpan,
  type RequestTraceDetail,
} from "@noname/contracts";
import { appHref } from "../../../platform/app-url-state";
import { fillLabelTemplate } from "../../../lib/label-template";
import { formatMilliseconds } from "../shared/format-duration";
import { criticalPathSpanIds, traceDisplayDuration, waterfallBar } from "./request-waterfall-model";

type RequestsLabels = AdminComponentProps<"RequestsAdmin">;

function outcomeLabel(labels: RequestsLabels, outcome: RequestOutcome): string {
  if (outcome === "error") return labels.waterfallErrorLabel;
  if (outcome === "rejected") return labels.waterfallRejectedLabel;
  return labels.waterfallOkLabel;
}

function outcomeClass(outcome: RequestOutcome): string {
  if (outcome === "error") return "bg-destructive/70";
  if (outcome === "rejected") return "bg-amber-500/60";
  return "bg-emerald-500/50";
}

export function RequestWaterfall({
  labels,
  detail,
  sessionsPath,
  window,
  sessionAllowed,
  replayAllowed,
}: Readonly<{
  labels: RequestsLabels;
  detail: RequestTraceDetail;
  sessionsPath: string;
  window: { from: string; to: string };
  sessionAllowed: boolean;
  replayAllowed: boolean;
}>) {
  const critical = criticalPathSpanIds(detail.spans);
  const totalMs = traceDisplayDuration(detail.spans);
  const sessionId = detail.summary.sessionId;
  const validSessionId = sessionId && isObservabilitySessionId(sessionId) ? sessionId : null;
  const replayAt = Date.parse(detail.summary.startTime);

  function renderSpan(span: RequestSpan) {
    const bar = waterfallBar(span, totalMs);
    const isCritical = critical.has(span.spanId);
    const safeAttributes = Object.entries(span.attributes).filter(([key]) =>
      STORED_SPAN_ATTRIBUTE_KEYS.has(key),
    );
    return (
      <li
        key={span.spanId}
        className={`rounded-md border px-3 py-2 ${
          isCritical ? "border-primary/60 bg-primary/5" : "bg-muted/20"
        }`}
        data-critical-path={isCritical ? "true" : "false"}
      >
        <div
          className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
          style={{ paddingLeft: `${span.depth * 12}px` }}
        >
          <span className="font-mono text-xs font-medium">{span.name}</span>
          <span className="text-xs text-muted-foreground">{span.service}</span>
          <span className="text-xs text-muted-foreground">
            {outcomeLabel(labels, span.outcome)}
          </span>
          {isCritical ? (
            <span className="text-[10px] font-medium uppercase text-primary">
              {labels.waterfallCriticalPathLabel}
            </span>
          ) : null}
          <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
            {formatOffset(span)} ·{" "}
            {formatMilliseconds(span.durationMs, labels.durationMillisecondsTemplate)}
          </span>
        </div>
        <div className="mt-1.5 h-2 w-full overflow-hidden rounded bg-muted">
          <div
            className={`h-full rounded ${outcomeClass(span.outcome)} ${
              isCritical ? "ring-2 ring-primary/50" : ""
            }`}
            style={{
              marginLeft: `${bar.leftPercent}%`,
              width: `${bar.widthPercent}%`,
            }}
          />
        </div>
        <details className="mt-1.5">
          <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
            {labels.waterfallTechnicalDetailsLabel}
          </summary>
          <dl className="mt-2 grid grid-cols-[minmax(0,auto)_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="font-mono text-muted-foreground">{labels.waterfallSpanIdLabel}</dt>
            <dd className="break-all font-mono">{span.spanId}</dd>
            <dt className="font-mono text-muted-foreground">{labels.waterfallParentSpanIdLabel}</dt>
            <dd className="break-all font-mono">{span.parentSpanId ?? "—"}</dd>
            {span.route ? (
              <>
                <dt className="font-mono text-muted-foreground">{labels.routeColumnHeader}</dt>
                <dd className="font-mono">{span.route}</dd>
              </>
            ) : null}
          </dl>
          <div className="mt-2 border-t pt-2">
            <p className="text-xs font-medium">{labels.waterfallAttributesLabel}</p>
            {safeAttributes.length > 0 ? (
              <dl className="mt-1 grid grid-cols-[minmax(0,auto)_1fr] gap-x-3 gap-y-1 text-xs">
                {safeAttributes.map(([key, value]) => (
                  <div key={key} className="contents">
                    <dt className="font-mono text-muted-foreground">{key}</dt>
                    <dd className="break-all font-mono">{value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p className="text-xs text-muted-foreground">{labels.waterfallNoAttributesLabel}</p>
            )}
          </div>
        </details>
      </li>
    );
  }

  function formatOffset(span: RequestSpan): string {
    return fillLabelTemplate(labels.waterfallOffsetTemplate, { offset: span.startOffsetMs });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium">{detail.summary.rootName}</span>
        <span className="text-muted-foreground">
          {detail.summary.route ?? labels.routeUnavailableLabel}
        </span>
        <span>{outcomeLabel(labels, detail.summary.outcome)}</span>
        <span className="tabular-nums text-muted-foreground">
          {formatMilliseconds(detail.summary.durationMs, labels.durationMillisecondsTemplate)}
        </span>
        <span className="text-muted-foreground">
          {labels.spansColumnHeader}: {detail.summary.spanCount}
        </span>
        {validSessionId && sessionAllowed ? (
          <a
            className="underline"
            href={appHref(sessionsPath, {
              from: window.from,
              to: window.to,
              session: validSessionId,
            })}
          >
            {labels.openSessionLabel}
          </a>
        ) : null}
        {validSessionId && replayAllowed ? (
          <a
            className="underline"
            href={appHref(sessionsPath, {
              from: window.from,
              to: window.to,
              session: validSessionId,
              tab: "replay",
              at: Number.isFinite(replayAt) ? String(replayAt) : null,
            })}
          >
            {labels.openReplayLabel}
          </a>
        ) : null}
      </div>
      {detail.truncated ? (
        <p className="text-xs text-amber-600">
          {fillLabelTemplate(labels.waterfallTruncatedTemplate, {
            shown: detail.spans.length,
            total: detail.spanCount,
          })}
        </p>
      ) : null}
      <div className="space-y-1">
        <p className="text-xs font-medium">{labels.waterfallTitle}</p>
        <p className="text-xs text-muted-foreground">{labels.waterfallHint}</p>
      </div>
      <ul className="space-y-1">{detail.spans.map(renderSpan)}</ul>
    </div>
  );
}
