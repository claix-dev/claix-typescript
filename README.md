# claix-ai

Official TypeScript SDK for [Claix](https://www.claix.dev). Claix is a deterministic transaction boundary for AI agents on SQL: **Retrieve** for tenant-scoped reads, **Guard** for writes, **Rollback** for compare-and-swap undo. The validation path does not call a model.

- Docs: https://www.claix.dev/documentation/sdks/typescript
- Package: https://www.npmjs.com/package/claix-ai
- Python SDK: https://github.com/claix-dev/claix-python · https://www.claix.dev/documentation/sdks

## Install

```sh
npm install claix-ai
```

Node 18+ (native `fetch`). The package has no runtime dependencies.

## One SDK, two targets

The same client talks to self-hosted [`claix-core`](https://github.com/claix-dev/claix-core) and to Claix Cloud. Switching is constructor options or environment variables.

```ts
import { Claix } from "claix-ai";

// Self-hosted Core (`npx @claix-dev/core serve`)
const core = new Claix({
  baseUrl: process.env.CLAIX_BASE_URL ?? "http://127.0.0.1:8787",
  apiKey: process.env.CLAIX_API_KEY,
  adminKey: process.env.CLAIX_ADMIN_KEY, // Core apply + approvals; falls back to apiKey
});

// Managed Cloud (default when baseUrl is omitted)
const cloud = new Claix({
  apiKey: process.env.CLAIX_API_KEY,
  connectionId: process.env.CLAIX_CONNECTION_ID,
});
```

`mode` defaults to `"auto"`: Cloud when `baseUrl` is missing or points at `claix.dev` / `*.supabase.co` / `/functions/v1`; Core for loopback and other hosts. Pass `mode: "cloud"` or `mode: "core"` to force the adapter behind a reverse proxy.

`claix serve` always requires `CLAIX_API_KEY` (at least 16 characters). On Core, `GET /rollback/:id` and `POST /rollback/:id/verify` accept `CLAIX_API_KEY` or `CLAIX_ADMIN_KEY`. `POST /rollback/:id/apply` and `/approvals*` use `adminKey`, and fall back to `apiKey` when the two keys are the same.

## 1. Tenant-scoped reads (`retrieve`)

HTTP Retrieve is `POST /retrieve/{agent}`. The agent name and the tenant identity come from your authenticated backend session. Never take `tenantId` from a tool argument the model filled in.

On **claix-core**, a fixed route runs with no model:

```ts
const result = await core.retrieve({
  agent: "acme-portal",
  route: "order-status",
  variables: { order_id: 101 },
  tenantId: session.tenantId,
});
console.log(result.rows, result.rowCount, result.truncated);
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

## 2. Guarded writes (`guard.execute` and `guard.check`)

`POST /check-sql` is deterministic. A deny is still HTTP 200: read `allowed` / `status`. `guard.check()` returns that decision. `guard.execute()` throws `ClaixPolicyDeniedError`.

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

## 3. Human-in-the-loop (`needs_approval`)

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
    await notifySlack(error.decisionId);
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

## 4. Compare-and-swap rollback

Inspect the artifact, verify the live rows READ ONLY, then apply in one call when `allow_apply` is on.

```ts
const shown = await core.rollback.get(rollbackId);
const verified = await core.rollback.verify(rollbackId);

if (verified.status === "drifted") {
  // A human edited the row. driftedPks is readable, e.g. ["101"]
  console.log(verified.driftedPks);
} else if (verified.canRevert) {
  await core.rollback.apply(rollbackId);
}
```

`rollback.get()` maps to `GET /rollback/{id}`. `rollback.verify()` maps to `POST /rollback/{id}/verify`. `rollback.apply()` maps to `POST /rollback/{id}/apply` and verifies again before it writes.

## Errors, timeouts, retries

| Class | When |
| --- | --- |
| `ClaixConfigError` | Missing key, check-only write without executor, unsupported mode call |
| `ClaixAuthError` | 401 / credential 403 |
| `ClaixPolicyDeniedError` | Guard deny, `rollback_apply_disabled` |
| `ClaixApprovalRequiredError` | `needs_approval` (`error.decisionId`) |
| `ClaixApprovalDriftError` | `approval_state_drift` |
| `ClaixRollbackDriftError` | apply 409 `rollback_drifted` (`error.driftedPks`) |
| `ClaixConflictError` | other 409 rollback / approval races |
| `ClaixRateLimitError` | 429 |
| `ClaixTimeoutError` / `ClaixConnectionError` | abort or transport failure |

Default timeout is 15 seconds. Pass `timeout` or `signal` per call. `maxRetries` defaults to `0`. Optional retries apply only to READ ONLY calls (`retrieve`, `health`, `status`, `rollback.get`, `rollback.verify`, Cloud `rollback.capabilities`). `guard.check`, `guard.execute`, approval redeem, and `rollback.apply` are never retried automatically: an `execute_on_allow` write may already have committed.

Engines: PostgreSQL, MySQL, MariaDB, SQL Server, SQLite.

Pure MCP clients can also run `npx @claix-dev/core mcp`. See `examples/` for Vercel AI SDK and OpenAI tool wiring.
