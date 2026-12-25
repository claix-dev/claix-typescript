<p align="center">
  <img src="https://raw.githubusercontent.com/claix-dev/claix-typescript/main/assets/claix-typescript-sdk.png" alt="Claix TypeScript SDK" width="100%" />
</p>

# Claix TypeScript SDK

Official TypeScript client for [Claix](https://www.claix.dev).

Claix sits between your SQL database and AI agents. **Guard** checks every write before it runs. **Rollback** captures a compare-and-swap undo for an allowed write. **Retrieve** returns tenant-scoped rows from allow-listed tables and columns. The check path is deterministic and does not call a model.

This SDK is the typed TypeScript surface for that product. The same client talks to [Claix Cloud](https://www.claix.dev) and to self-hosted [Claix Core](https://github.com/claix-dev/claix-core).

- Docs: https://www.claix.dev/documentation/sdks/typescript
- Guard: https://www.claix.dev/guard
- Rollback: https://www.claix.dev/rollback
- Retrieve: https://www.claix.dev/documentation/call-an-agent
- Package: https://www.npmjs.com/package/claix-ai
- Current release: `claix-ai@2.1.0`
- Python SDK: https://github.com/claix-dev/claix-python

## What Claix does

| Surface | Role |
| --- | --- |
| **Guard** | Deterministic SQL firewall. A write is `allow`, `deny`, or `needs_approval`. By default Claix does not run the statement. With `execute_on_allow`, Claix runs the allowed write and returns `executed: true`. Optional `plan_guard` can deny `full_table_scan_blocked`, `estimated_rows_exceeded`, `plan_cost_exceeded`, and `unindexed_foreign_key_blocked`, and returns `planSummary`. |
| **Rollback** | Built into Guard. Claix stores a read-only pre-image and inverse SQL. You can inspect it, verify the live rows READ ONLY, and apply the undo when `allow_apply` is on. |
| **Retrieve** | Scoped reads. The agent asks through a named agent. Tenant identity comes from your backend session, never from a model-filled tool argument. |

Engines: PostgreSQL, MySQL, MariaDB, SQL Server, SQLite. Claix connects read-only by default. Write grants are optional and listed at https://www.claix.dev/permissions.

## Install

```sh
npm install claix-ai@2.1.0
```

The published package name is `claix-ai`. Import `{ Claix }` or `{ ClaixClient }`. Version `2.1.0` adds SQL PII masking, `plan_guard`, `guard.preview()`, structured `changesPreview`, and the rollback frontier (`get` / `verify` / `apply`, invariants, `max_age`).

Node 18+ (native `fetch`). The package has no runtime dependencies.

## One SDK, two targets

The same client talks to self-hosted Claix Core and to Claix Cloud. Switching is constructor options or environment variables.

```ts
import { Claix } from "claix-ai";

// Self-hosted Core (`npx @claix-dev/core serve`)
const core = new Claix({
  baseUrl: process.env.CLAIX_BASE_URL ?? "http://127.0.0.1:8787",
  apiKey: process.env.CLAIX_API_KEY,
  adminKey: process.env.CLAIX_ADMIN_KEY, // Core apply + approvals; falls back to apiKey
});

// Claix Cloud (default when baseUrl is omitted)
const cloud = new Claix({
  apiKey: process.env.CLAIX_API_KEY,
  connectionId: process.env.CLAIX_CONNECTION_ID,
});
```

`mode` defaults to `"auto"`: Cloud when `baseUrl` is missing or points at `claix.dev` / `*.supabase.co` / `/functions/v1`; Core for loopback and other hosts. Pass `mode: "cloud"` or `mode: "core"` to force the adapter behind a reverse proxy.

`claix serve` always requires `CLAIX_API_KEY` (at least 16 characters). On Core, `GET /rollback/:id` and `POST /rollback/:id/verify` accept `CLAIX_API_KEY` or `CLAIX_ADMIN_KEY`. `POST /rollback/:id/apply` and `/approvals*` use `adminKey`, and fall back to `apiKey` when the two keys are the same.

## 1. Retrieve — tenant-scoped reads

HTTP Retrieve is `POST /retrieve/{agent}`. The agent name and the tenant identity come from your authenticated backend session. Never take `tenantId` from a tool argument the model filled in.

On **Claix Core**, a fixed route runs with no model:

```ts
const result = await core.retrieve({
  agent: "acme-portal",
  route: "order-status",
  variables: { order_id: 101 },
  tenantId: session.tenantId,
});
console.log(result.rows, result.rowCount, result.truncated, result.maskedColumns);
```

When a route exposes a PII column through a SQL mask (`email`, `last4`, `phone`, `prefix`, `redact`), Retrieve returns the masked value and lists the column on `maskedColumns`:

```ts
const contact = await core.retrieve({
  agent: "acme-portal",
  route: "order-contact",
  variables: { order_id: 101 },
  tenantId: session.tenantId,
});
// contact.rows[0].customer_email === "a***@acme.com"
// contact.maskedColumns === ["customer_email"]
```

On **Claix Cloud**, Retrieve currently accepts `questions` (the hosted function plans SQL inside the allow-listed routes):

```ts
const result = await cloud.retrieve({
  agent: "acme-portal",
  questions: [{ question: "pending orders for this account" }],
  tenantId: session.tenantId,
});
```

The SDK sends tenant identity as `x-claix-tenant-vars` and, on Retrieve, also as body `tenant_vars`. Core direct-route responses include `rows` and `truncated`. Cloud question responses keep `ia_response` on `result.answers` and flatten any `rows` they contain.

`retrieve.ask(agent, questions)` remains as a compatibility alias.

## 2. Guard — writes

`POST /check-sql` is deterministic. A deny is still HTTP 200: read `allowed` / `status`. `guard.check()` returns that decision. `guard.execute()` throws `ClaixPolicyDeniedError`.

`guard.preview()` (or `guard.check({ dryRun: true })`) is a READ ONLY simulation. It returns `dryRun: true`, `executed: false`, `changesPreview` (`before` → `after`, with secrets redacted) and `planSummary`. Never pass `dryRun: true` to `guard.execute()`: the SDK throws `ClaixConfigError` and does not call a local executor.

```ts
const preview = await core.guard.preview({
  sql: "UPDATE orders SET status = $1 WHERE id = $2",
  params: ["cancelled", 101],
  tenantId: session.tenantId,
});
console.log(preview.changesPreview?.rows[0]?.before, preview.changesPreview?.rows[0]?.after);
console.log(preview.planSummary);
```

When the matching Guard has `execute_on_allow: true`, Claix runs the DML itself and returns `executed: true`. The SDK then **does not** call your local executor.

```ts
const outcome = await core.guard.execute({
  sql: "UPDATE orders SET status = $1, notes = $2 WHERE id = $3",
  params: ["cancelled", "cancelled_by_agent", 101],
  tenantId: session.tenantId,
  actorId: session.userId,
});
// outcome.executedBy === "claix"
// outcome.rollbackId is the CAS artifact id
```

Check-only (`executed: false`) is the default. Pass your own driver:

```ts
const outcome = await core.guard.execute({
  sql: "INSERT INTO orders (id, tenant_id, status) VALUES ($1, $2, $3)",
  params: [106, session.tenantId, "pending"],
  tenantId: session.tenantId,
  executor: (sql, params) => db.query(sql, params as unknown[]),
});
```

If the rule is check-only and you omit `executor`, the SDK throws `ClaixConfigError`.

## 3. Approvals

```ts
import { ClaixApprovalRequiredError } from "claix-ai";

try {
  await core.guard.execute({
    sql: "UPDATE orders SET notes = $1 WHERE id = $2",
    params: ["needs_human", 104],
    tenantId: session.tenantId,
    actorId: session.userId,
  });
} catch (error) {
  if (error instanceof ClaixApprovalRequiredError) {
    await notifySlack(error.decisionId, error.decision?.changesPreview);
  }
}
```

On Core, an operator approves with `CLAIX_ADMIN_KEY`:

```ts
await core.approvals.approve(decisionId, "reviewed");
await core.guard.execute({
  sql: "UPDATE orders SET notes = $1 WHERE id = $2",
  params: ["needs_human", 104],
  tenantId: session.tenantId,
  actorId: session.userId,
  decisionId,
});
```

On Cloud, a person approves in Slack or the dashboard. The agent then redeems the same `decision_id` with `guard.redeem()` / `guard.check({ decisionId })`. If the rows moved while you waited, Guard denies with `approval_state_drift` and `guard.execute()` throws `ClaixApprovalDriftError`.

## 4. Rollback — compare-and-swap undo

Inspect the artifact, verify the live rows READ ONLY, then apply in one call when `allow_apply` is on.

```ts
const shown = await core.rollback.get(rollbackId);
const verified = await core.rollback.verify(rollbackId);

if (verified.status === "drifted") {
  // A human edited the row. driftedPks is readable, e.g. ["101"]
  console.log(verified.driftedPks);
} else if (verified.status === "invariant_drifted") {
  // A sibling-table probe failed, e.g. [{ name: "no_refund_issued", pk: "101" }]
  console.log(verified.failedInvariants);
} else if (verified.status === "expired") {
  console.log(verified.expiresAt);
} else if (verified.canRevert) {
  await core.rollback.apply(rollbackId);
}
```

`rollback.apply()` throws `ClaixRollbackDriftError` on `rollback_drifted`, `ClaixRollbackInvariantDriftError` on `rollback_invariant_drifted`, and `ClaixRollbackExpiredError` on `rollback_expired`.

`rollback.get()` maps to `GET /rollback/{id}`. `rollback.verify()` maps to `POST /rollback/{id}/verify`. `rollback.apply()` maps to `POST /rollback/{id}/apply` and verifies again before it writes.

## Errors, timeouts, retries

| Class | When |
| --- | --- |
| `ClaixConfigError` | Missing key, check-only write without executor, `dryRun` on `execute`, `dryRun` + `decisionId`, unsupported mode call |
| `ClaixAuthError` | 401 / credential 403 |
| `ClaixPolicyDeniedError` | Guard deny (`full_table_scan_blocked`, `estimated_rows_exceeded`, `plan_cost_exceeded`, `unindexed_foreign_key_blocked`, `rollback_unsafe_cascade`, `rollback_unsafe_trigger`), `rollback_apply_disabled` |
| `ClaixApprovalRequiredError` | `needs_approval` (`error.decisionId`, `error.decision.changesPreview`) |
| `ClaixApprovalDriftError` | `approval_state_drift` |
| `ClaixRollbackDriftError` | apply 409 `rollback_drifted` (`error.driftedPks`) |
| `ClaixRollbackInvariantDriftError` | apply 409 `rollback_invariant_drifted` (`error.failedInvariants`) |
| `ClaixRollbackExpiredError` | apply 409 `rollback_expired` (`error.expiresAt`) |
| `ClaixConflictError` | other 409 rollback / approval races |
| `ClaixRateLimitError` | 429 |
| `ClaixTimeoutError` / `ClaixConnectionError` | abort or transport failure |

Default timeout is 15 seconds. Pass `timeout` or `signal` per call. `maxRetries` defaults to `0`. Optional retries apply only to READ ONLY calls (`retrieve`, `health`, `status`, `rollback.get`, `rollback.verify`, Cloud `rollback.capabilities`). `guard.check`, `guard.execute`, approval redeem, and `rollback.apply` are never retried automatically: an `execute_on_allow` write may already have committed.

Pure MCP clients can also run `npx @claix-dev/core mcp`. See `examples/` for Vercel AI SDK and OpenAI tool wiring.
