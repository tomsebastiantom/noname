# `@noname/contracts/workflows-sdk` — the generated workflow client (A3)

A typed client for the external workflow API. Every type and every path in it is **generated**, not written:
`src/generated.ts` is produced from two sources, and a test fails when the committed file and those sources
disagree.

## Where it lives, and how it is regenerated

|                                      |                                                                                                       |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| Package                              | `@noname/contracts`, subpath `./workflows-sdk` (source-first, like the rest of the contracts package) |
| Generated module                     | `packages/contracts/src/workflows-sdk/generated.ts`                                                   |
| Client (hand-written transport only) | `packages/contracts/src/workflows-sdk/index.ts`                                                       |
| Generator (pure function)            | `packages/contracts/src/workflows-sdk/generate.ts`                                                    |
| Regeneration command                 | `pnpm generate:workflow-sdk`                                                                          |
| Drift test                           | `packages/server/src/domains/workflows/sdk-drift.test.ts`                                             |
| Usage sample                         | `packages/contracts/src/workflows-sdk/example.ts` (executed by `index.test.ts`)                       |

The generator reads:

1. **`workflowRouteTable`** (`@noname/contracts/workflows`) — method, path, path parameters, request body/query
   descriptors, response descriptor, and which credential each route accepts. The server parses its responses with
   the _same_ entries, so the client and the server cannot describe different APIs.
2. **`workflowCapabilities()`** (`packages/server/src/domains/workflows/capabilities.ts`) — the step vocabulary,
   drivers, modifiers, limits and `notYet` vocabulary. It is passed in by the regeneration script, because the
   contracts package cannot import the server; the manifest itself is generated from the validator's zod schemas,
   so the chain is validator → manifest → SDK types.

Do not edit `generated.ts` by hand: the drift test is the single staleness gate. It compares the committed file with
a fresh generation and fails otherwise. The generator emits exactly the formatter's own output, so regenerating
never leaves the tree dirty.

## What a caller gets

```ts
import {
  createWorkflowClient,
  SDK_STEP_TYPES, // ["send", "resolve", …] from the manifest
  SDK_STEP_TRAITS, // { wait: { blocking: true, allowsNext: true }, … }
  SDK_LIMITS, // the definition limits the server enforces
  SDK_OPERATIONS, // every operation: method, path, params, auth
  WorkflowApiError, // status + code, e.g. WORKFLOW_TOKEN_REVOKED
} from "@noname/contracts/workflows-sdk";
```

The client has one typed method per operation (`startRun`, `run`, `runEvents`, `deliverEvent`, `resumeRun`,
`cancelRun`, `runs`, `capabilities`, `validate`, definitions, tokens), plus the generic `call(operation, input)`.
Responses are parsed with the contract's own schema before your code sees them, and a refusal is thrown as
`WorkflowApiError` carrying the envelope's `code`.

## Usage sample (token credential, no human session)

```ts
import { createWorkflowClient } from "@noname/contracts/workflows-sdk";

const client = createWorkflowClient({
  baseUrl: "https://acme.example",
  // A token scoped to one tenant + one workflow: start, deliver, read. Minted once with a human session.
  credential: { kind: "token", token: process.env.WORKFLOW_TOKEN! },
});

const started = await client.startRun({
  body: { name: "order-thanks", input: { customer: "sam@example.com" }, driver: "durable" },
});

// The timeline is incremental: keep the cursor, ask for what happened since it.
const page = await client.runEvents({ params: { id: started.run.id }, query: { afterSeq: 0 } });

// Deliver the event the run is parked on. 202 accepted: the worker resolves the waiting run.
await client.deliverEvent({
  body: { event: "payment.succeeded", correlationKey: "sam@example.com" },
});

const after = await client.run({ params: { id: started.run.id } });
```

The same three calls are implemented end to end in `example.ts` (`runOrderThanksIntegration`) and executed by
`index.test.ts`, so the sample cannot rot silently.

## Which credential, which operation

`SDK_OPERATIONS[operation].auth` says it, and `canCallWithWorkflowToken(operation)` answers it:

- `"either"` — a scoped workflow token may call it: `runs`, `startRun`, `run`, `runEvents`, `resumeRun`,
  `cancelRun`, `deliverEvent`;
- `"session"` — a human session only: `capabilities`, `validate`, `definitions`, `createDefinition`,
  `publishDefinition`, `backlog`, `mintToken`, `tokens`, `revokeToken`.

The client refuses a `session` operation on a token credential before the round trip, so an over-broad call is a
type-level/wiring error rather than a production 403.

Scopes inside a token, and what each one actually reaches:

- `start` — start a run of its workflow, and **cancel any non-terminal run of its workflow** (not only the ones this
  credential started: a credential that may create work must be able to stop it, and runs do not record which
  credential started them);
- `deliver` — deliver an event, and **resume** a parked run. Resume is the deadline path: it advances the run as if its
  deadline had passed, so it can move a run past a `wait` and never reports a `wait`/`await` event as having arrived;
- `read` — list its workflow's runs, read one, and poll its timeline.

A token is bound to one workflow **name**; the server refuses a run or a definition of another workflow
(`WORKFLOW_WORKFLOW_MISMATCH`) and a request claiming another tenant (`WORKFLOW_TENANT_MISMATCH`). Nothing here is a
versioned public API yet — see the compatibility note in `docs/progress/L24.md` — so a client should pin the version it
was generated against and regenerate with `pnpm generate:workflow-sdk` when the server moves.
