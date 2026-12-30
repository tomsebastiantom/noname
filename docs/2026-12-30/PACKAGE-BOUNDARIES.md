# Package boundaries — current rules

**Status:** current from 2026-12-30. Supersedes the general package-creation guidance in
[SHARED-PACKAGES.md](../2026-07-31/SHARED-PACKAGES.md) (historical).
**Applies to:** creating, merging, or moving workspace packages under `packages/`.
**Package-specific rules:** a package README may set a stricter admission bar for its own exports
(for example, [`@noname/shared`](../../packages/shared/README.md)); it does not override this policy.

Treat a workspace package as a seam with an owner and a public interface, not as a folder with a
`package.json`. The default home for code is the package that already owns it. Extract a package only
when a boundary below is real.

## Create a package only for a real boundary

Create one when at least one of these is true:

1. **Separate runtime or tool.** The code is an app, worker, CLI, or operational tool with its own
   entrypoint, deploy, or build. These are runtime roots, not shared libraries.
2. **Cross-runtime seam.** Two or more packages in different runtime planes need the same rule or
   contract, and no single consumer can own it without a cycle or a misleading dependency. This is why
   `@noname/http` and `@noname/retry` exist even though they are small.
3. **Dependency or runtime isolation.** A dependency, side effect, or kind of data must stay out of
   unrelated packages: the Automerge protocol in `@noname/collab`, runtime-neutral signing primitives in
   `@noname/signing`, or test/demo data in `@noname/fixtures`.
4. **Independent contract or security owner.** The code owns a stable contract or security invariant that
   drifts into bugs when copied, and the natural runtime package cannot own it without dragging along an
   unrelated runtime concern. `@noname/auth` and `@noname/contracts` are examples.
5. **Real distribution or release lifecycle.** There is a concrete external consumer or an independent
   release schedule. A possible future consumer is not a reason to create a package.

**Consumer count is evidence, not a threshold.** A two-consumer rule can be a valid package when the
consumers sit in different runtime planes; a generic helper can still need a higher bar. The `3+`
condition in `@noname/shared` is a package-specific guard against a junk drawer, not the repo-wide
package rule.

## Keep code in its owner by default

Keep the code as a folder inside the owning package when it has one owner and one primary consumer, the
dependencies and change cadence stay with that owner, and no isolation boundary above applies. File
count and line count do not create a boundary.

When a smaller API is useful but the owner, dependencies, and change cadence are unchanged, add an
entrypoint to the owner's `exports` instead of creating a package. Existing examples are
`@noname/collab/spec-equal` (dependency-free equality without pulling in Automerge for the consumer) and
`@noname/contracts/workflows-sdk` (generated code whose only source is the contracts package).

## Combine packages when their seams have merged

Combine two packages when both are libraries rather than runtime roots or tools, they share an owner,
consumer, dependency policy, and change cadence, and neither provides an isolation or distribution
boundary anymore. Merge into the natural owner, update every import, and delete the old package
manifest and re-exports. A lower package count by itself is not a reason to merge.

Keep packages narrow in the other direction too: `@noname/shared` must not become a `utils` or `common`
package absorbing network, crypto, CRDT, or domain code just because those packages are small.

## Record the decision

Before adding or merging a package:

1. Name the boundary rule above that applies, the owner, the consumers, and the dependency direction.
2. Try the existing owner and a subpath first; record why it is insufficient when creating a new package.
3. Define the public surface in `exports`; import it by package name, never through another package's
   relative path.
4. Keep the dependency graph acyclic and declare every workspace dependency in the manifest.
5. Put the rationale in a dated decision record and the round's progress file. Revisit the boundary
   when its consumer, owner, or dependency needs change.

## Application to the current tree (2026-12-30)

The current 21 private packages have no dependency cycles; most export TypeScript source, so the
package boundary is mainly an ownership and dependency seam rather than a release unit. The small
lower-level packages `http`, `retry`, `shared`, `signing`, `collab`, `notification-defaults`, and
`fixtures` meet the rules above and stay separate.

`@noname/browser-sdk` is the one boundary to reassess when it is next touched: it is explicitly not
published ([BSDK-09](../2026-11-28/OWNER-DECISIONS.md)), only `@noname/client` consumes it, and its
separate build produces the `dist` artifact that client typechecks depend on. Keep it separate if a
second consumer or external distribution becomes real; otherwise fold it into `client` behind the same
internal interface.

## Alternatives considered

- **A numeric threshold (`LOC`, consumer count, package count).** Rejected: `http` and `retry` are tiny
  but sit across runtime boundaries, while `browser-sdk` is large but has one internal consumer and no
  distribution. Neither size nor count measures a seam.
- **Merge all small lower-level packages into `@noname/shared` or a new kernel package.** Rejected: it
  would mix pure helpers with network, crypto, and CRDT dependencies, break the isolation those
  packages exist to provide, and create the junk drawer the shared package rules forbid.
- **Keep the packages and publish one seam-based rule.** Chosen: it preserves the justified boundaries,
  gives future package decisions a single test, and names the one current reassessment candidate.

## Sources

The decision uses primary-source guidance, not a numeric optimum:

- [Nx — Project Size](https://nx.dev/docs/kb/project-size): project granularity is about trade-offs;
  split for ownership, test/cache boundaries, and enforced APIs, not for line count.
- [Nx — Monorepo Folder Structure](https://nx.dev/docs/kb/folder-structure): group by domain and promote
  shared code when another domain needs it.
- [Nx — Code Ownership](https://nx.dev/docs/kb/code-ownership): a package's exported API is what protects
  it from accidental coupling.
- [Nx — Release Projects Independently](https://nx.dev/docs/guides/nx-release/release-projects-independently):
  independent releases are opt-in when schedules genuinely differ.
- [Turborepo — Internal Packages](https://turborepo.dev/docs/core-concepts/internal-packages): internal
  workspace packages are cheaper than publishable packages; publishing is for external distribution.
- [Bun — Workspaces](https://bun.sh/docs/pm/workspaces): workspace linking and version rewriting are
  publication mechanics, not a rule for package granularity.
