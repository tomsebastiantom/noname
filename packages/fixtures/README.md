# @noname/fixtures

Deterministic, immutable fixtures shared by seeding and tests.

## What this package is

- **Data only.** Plain objects and pure builders — no environment reads, no I/O, no runtime packages.
- **Not shipped.** Nothing in this package is part of a deployed runtime artifact; it exists so the seeder and
  tests describe the same example emails instead of each inventing one.

## Dependency policy

| Consumer | Where it belongs | Why |
|---|---|---|
| `packages/server` | `devDependencies` | tests use the fixtures; production code must not import them |
| `packages/seeding` | `dependencies` | the seeder is an operational tool that writes these fixtures into a tenant |

A **runtime** dependency from any other package is a design error: it puts example content on a deploy path. If a
service ever needs the bytes, copy them into that service's own seed data rather than importing this package.

## Exports

`./notifications` — the email specs (welcome, form submitted, form confirmation, agent task complete, agent
review requested). There is no root export; an empty `"."` entry point used to exist and exported nothing.
