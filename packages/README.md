# Workspace packages

Before creating a package, merging packages, or moving code between packages, read
[Package boundaries — current rules](../docs/2026-12-30/PACKAGE-BOUNDARIES.md).

A package-specific README can impose a stricter admission rule for its own exports. For example,
[`@noname/shared`](./shared/README.md) requires 3+ consumers and zero runtime dependencies.
