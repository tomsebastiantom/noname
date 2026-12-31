---
name: splitting-large-functions
description: >-
  Use only when the user asks to split an oversized function, factory or component, or to work
  through a backlog of them; split along responsibilities with behaviour unchanged.
---

# Splitting large functions

Split along responsibilities, with behaviour unchanged. The line limit is a signal; the goal is that
the next change needs only one small part to be read.

## One function

1. **Measure** the function's source line span and note the count. Noname's linter has no function-size
   rule today (`bunfig.toml` `[lint.rules]`); use the linter if one is added. Record how you counted.
2. **Pin behaviour.** Run the covering tests. For a path with no test (errors, ordering, permissions,
   transactions), write one against the old code first.
3. **List the jobs** the function does, in plain words. Those are the seams.
4. **Move one job at a time**, running tests after each. Pass dependencies in; do not reach into a
   shared closure.
5. **Verify:** scoped tests, typecheck and lint for the touched packages/domains. Report before and
   after counts, and anything not run.

Keep the split behaviour-preserving. Moving code and changing behaviour are separate changes. A bug
found on the way is reported, not silently fixed in the same change.

## Pick the seam by shape

| Shape | Split into | Keep together |
|---|---|---|
| Service factory with many methods | one module per use-case group; factory only wires them | a check and the write it guards |
| Storage adapter | one module per aggregate or table group; shared row mappers | statements in one transaction |
| Loop or orchestrator | explicit state plus named stages that return a decision | the order of safety checks, visible in the loop |
| UI component | data hooks, pure view models, presentational components | state that changes together |
| Route or action registration | one registrar per resource | shared middleware order |

A shape not listed: split by "what would change for a different reason".

## A split is done when

- every extracted part has a name that says what it decides or does;
- none takes a bag of everything (the old closure passed as one `deps` or `ctx` object);
- none is itself over the limit;
- public exports, error codes and order of side effects are unchanged.

`part1`/`helpers` names, or a result just under the limit because the rest moved into one new giant,
mean the seams are wrong. Go back to step 3.

## A backlog of them

Do not split everything. Rank by size **and** how often the file changes
(`git log --since="3 months ago" --format= --name-only | sort | uniq -c | sort -rn`).

- Large and often changed: split now, one function per change.
- Long but flat (data tables, label maps, declarative config): exempt it with a stated reason.

**Stop and report** when a split would need a behaviour change, or the function controls money,
permissions or tenant isolation and has no test that pins its current behaviour. Do not split it;
report the blocker and the missing coverage.
