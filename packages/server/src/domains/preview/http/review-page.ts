import type { ReviewShareStatus } from "../shares";

/**
 * The reviewer's page, rendered by the server on purpose.
 *
 * A share link must work for a person who has no account and no client bundle: the storefront SPA only
 * renders after a schema fetch the reviewer's browser *can* make, but the review controls must not depend
 * on the app's routing at all (the client's route table is not the reviewer's concern). So the landing page
 * is two links and two forms of plain HTML — the same shape every hosting provider's password-gated deploy
 * preview uses. No iframe: the edge's CSP sets `frame-ancestors 'none'`, so embedding the storefront is not
 * an option and pretending otherwise would be a broken page in production.
 */

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const STATE_LABEL: Record<ReviewShareStatus["state"], string> = {
  pending: "Waiting for review",
  approved: "Approved",
  changes_requested: "Changes requested",
  revoked: "Link revoked",
  expired: "Link expired",
};

const STATE_TONE: Record<ReviewShareStatus["state"], string> = {
  pending: "#b45309",
  approved: "#047857",
  changes_requested: "#b91c1c",
  revoked: "#6b7280",
  expired: "#6b7280",
};

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; background: #f7f7f8; color: #111; }
  main { max-width: 640px; margin: 48px auto; padding: 32px; background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .pill { display: inline-block; padding: 2px 10px; border-radius: 999px; color: #fff; font-size: 12px; font-weight: 600; }
  dl { display: grid; grid-template-columns: 120px 1fr; gap: 6px 16px; margin: 24px 0; font-size: 14px; }
  dt { color: #6b7280; }
  dd { margin: 0; }
  .actions { display: flex; gap: 12px; flex-wrap: wrap; margin-top: 24px; }
  button, a.button { display: inline-block; padding: 10px 16px; border-radius: 8px; border: 1px solid #d1d5db; background: #fff; color: #111; font: inherit; cursor: pointer; text-decoration: none; }
  button.primary { background: #111; border-color: #111; color: #fff; }
  .note { margin-top: 24px; font-size: 13px; color: #6b7280; }
  .warn { margin: 16px 0; padding: 12px; border: 1px solid #fca5a5; background: #fef2f2; color: #991b1b; border-radius: 8px; font-size: 14px; }
  h2 { font-size: 15px; margin: 24px 0 8px; }
  ul.threads { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; }
  ul.threads li { border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; font-size: 14px; }
  ul.threads .meta { display: block; color: #6b7280; font-size: 12px; margin-bottom: 4px; }
  ul.threads li.resolved { opacity: 0.6; }
  textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 8px 10px; border: 1px solid #d1d5db; border-radius: 8px; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

export function renderReviewPage(input: {
  record: { snapshotId: string; audienceKey: string | null; locale: string | null; path: string };
  status: ReviewShareStatus;
  /** Server-relative approval endpoint for this token. */
  approvalPath: string;
  /** Server-relative comment endpoint for this token. */
  commentsPath: string;
  /** False when the deployment has no comment store: the form is hidden instead of returning a JSON 503. */
  commentsEnabled: boolean;
  /** Every thread written on this changeset, oldest first. Read-only: the reviewer cannot resolve. */
  comments: ReadonlyArray<{
    id: string;
    body: string;
    authorKind: "member" | "reviewer";
    createdAt: string;
    resolvedAt: string | null;
    elementPath: string | null;
    orphaned: boolean;
  }>;
}): string {
  const { record, status, approvalPath, commentsPath, commentsEnabled, comments } = input;
  const decided = status.decision !== null;
  const staleWarning = status.stale
    ? `<div class="warn">This changeset was republished after it was approved, so the approval no longer
       describes what is published to preview.</div>`
    : "";
  const decisionRow = decided
    ? `<dt>Decision</dt><dd>${escapeHtml(STATE_LABEL[status.state])}${
        status.decidedAt
          ? ` — ${escapeHtml(new Date(status.decidedAt).toISOString().replace("T", " ").slice(0, 16))} UTC`
          : ""
      }</dd>`
    : "";
  const thread =
    comments.length === 0
      ? `<p class="note">No comments on this version yet.</p>`
      : `<ul class="threads">${comments
          .map((comment) => {
            const anchor = comment.elementPath
              ? comment.elementPath
              : comment.orphaned
                ? "Section no longer in this version"
                : "Whole version";
            const state = comment.resolvedAt
              ? " · resolved"
              : comment.orphaned
                ? " · orphaned"
                : "";
            return `<li${comment.resolvedAt ? ' class="resolved"' : ""}>
       <span class="meta">${escapeHtml(comment.authorKind === "reviewer" ? "Reviewer" : "Agency")} · ${escapeHtml(
         comment.createdAt.slice(0, 16).replace("T", " "),
       )} UTC · ${escapeHtml(anchor)}${state}</span>
       ${escapeHtml(comment.body)}</li>`;
          })
          .join("")}</ul>`;
  const commentForm = commentsEnabled
    ? `<form method="post" action="${escapeHtml(commentsPath)}">
       <textarea name="body" rows="3" maxlength="4000" required
         placeholder="What should change on this version?"></textarea>
       <div class="actions"><button class="primary" type="submit">Post comment</button></div>
     </form>`
    : `<p class="note">Commenting is not available on this deployment.</p>`;

  return layout(
    `Review — ${record.path}`,
    `<h1>Review this page</h1>
     <p><span class="pill" style="background:${STATE_TONE[status.state]}">${escapeHtml(STATE_LABEL[status.state])}</span></p>
     ${staleWarning}
     <dl>
       <dt>Page</dt><dd><code>${escapeHtml(record.path)}</code></dd>
       <dt>Changeset</dt><dd><code>${escapeHtml(record.snapshotId.slice(0, 8))}</code></dd>
       ${record.locale ? `<dt>Locale</dt><dd>${escapeHtml(record.locale)}</dd>` : ""}
       ${record.audienceKey ? `<dt>Audience</dt><dd>${escapeHtml(record.audienceKey)}</dd>` : ""}
       <dt>Link expires</dt><dd>${escapeHtml(status.expiresAt.slice(0, 10))}</dd>
       ${decisionRow}
     </dl>
     <div class="actions">
       <a class="button" href="${escapeHtml(record.path)}" target="_blank" rel="noopener noreferrer">Open the page</a>
     </div>
     <form method="post" action="${escapeHtml(approvalPath)}">
       <div class="actions">
         <button class="primary" type="submit" name="decision" value="approved">Approve this version</button>
         <button type="submit" name="decision" value="changes_requested">Request changes</button>
       </div>
     </form>
     <h2>Comments on this version</h2>
     ${thread}
     ${commentForm}
     <p class="note">This link shows unpublished changes and nothing you do here changes the live site.
     Approval records what you reviewed; publishing stays with the agency.</p>`,
  );
}

export function renderReviewError(status: number, title: string, message: string): string {
  return layout(
    title,
    `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>
     <p class="note">Error ${status} — ask the person who sent you the link for a new one.</p>`,
  );
}
