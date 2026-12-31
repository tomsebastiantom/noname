# Owner-declared hotfix — manual mode

**Owner-only. Not an agent skill.** Do not read, load or act on this file unless the owner has explicitly said
"this is a hotfix" and assigned this session. Agents never classify their own work as a hotfix.

Normal work uses the lead service and separate lane worktrees. This mode is only the owner-declared exception: the
assigned session runs the merge/push and the stack manually while the lead service is paused. The owner accepts that
the service merge train, service gates, walk window and generated evidence are not used for this one change. Root
cause, tests, independent review, no compatibility or legacy shortcuts, and honest evidence still apply.

## Inputs

- Owner message declaring a hotfix and naming this session.
- The incident/reproduction and the expected behaviour.
- A clean original worktree `C:\Workspace\noname`, on `main`, with `main == origin/main`.

## Steps

1. **Record the authorization.** In `docs/progress/<hotfix>.md`, record the owner's declaration, the incident/
   reproduction, affected paths and base SHA. Do not start without it.
2. **Pause the lead service.** `bun run lead drain --timeout 120 --json` (or
   `bun run lead pause --reason hotfix --json`). This stops dispatch, so other merges, waves and stack requests wait
   while the service, its leases and plugin supervision stay alive. If the service is not running, the owner
   restarts it through the plugin first. Do not `lead stop`.
3. **Check the original worktree is clean.** `git status --porcelain` must be empty. If it is not, stop and report;
   never stash, commit or discard another session's work. Confirm `main == origin/main`.
4. **Stop the dev stack.** `bun run env stop --owner lead-service --run host --json`. Run it under the service
   identity only in this mode; the paused service still holds the stack lease. Confirm the stack is stopped before
   checking out the hotfix branch, because the stack serves the original worktree.
5. **Branch and fix.** `git fetch origin`, `git switch -c hotfix/<name> origin/main`. Make the smallest root-cause
   fix. Add a parent-failing test, run the scoped checks, and record commands, exit codes and counts. No unrelated
   refactor, compatibility shim, legacy path or weakened test.
6. **Independent review.** Code changes: a different agent (not the author) reviews the hotfix commit read-only:
   Standards/Architecture (including the DDD checklist for server changes) and Spec. Docs-only changes need no review
   unless the user (owner) asked. Fix findings and get the delta re-check. Reviewers do not run gates.
7. **Merge and push manually.** Switch to `main` and merge the hotfix branch (`git merge --no-ff hotfix/<name>`).
   Run the checks the change needs and record what ran and what did not. Push `main` directly:
   `git push origin main`. This manual push is authorized only because the owner declared this hotfix and the lead
   service is paused. Confirm the original worktree is clean and `HEAD == origin/main`.
8. **Start the stack and test on main.** `bun run env start --owner lead-service --run host --json`; wait until it
   is ready. Drive the accepted DSH-sidebar browser test on the merged `main` and record exact URLs, actions, what
   was seen and screenshots. A failed test is reported; do not paper over it.
9. **Resume the lead service.** `bun run lead resume --json`, then `bun run lead status --write-doc`. If the stack
   is not serving the merged SHA or is unhealthy, refresh it through the normal service request. Normal work
   resumes.
10. **Close.** Record the incident, owner authorization, root cause, review verdict, fix SHA, checks run/skipped,
    live evidence and any residual `D-nnn` rows. Delete the merged hotfix branch. Do not hand-edit generated
    `COORDINATION-STATUS.md` or `LIVE-WALKS.md`.

## Limits

- This mode is never selected by an agent, never used for ordinary urgent/feature/debt work, and never used to jump
  the service queue while the service is healthy.
- Only the original worktree is used, and only by this assigned hotfix session. All other work stays in separate
  worktrees.
- If any precondition fails (service cannot start, worktree dirty, stack not stopped, review not complete, tests
  fail), stop and report. Do not improvise a different merge/stack path.
- There is currently no remote GitHub push rule; direct push works because the repository has no ruleset. If one is
  added later, the owner must account for this mode before enabling it.
