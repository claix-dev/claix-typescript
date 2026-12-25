import { describe, expect, it, vi } from "vitest";
import { ClaixClient } from "../../src/client.ts";
import {
  ClaixConfigError,
  ClaixPolicyDeniedError,
  ClaixRollbackExpiredError,
  ClaixRollbackInvariantDriftError,
} from "../../src/errors.ts";
import { createMockFetch, jsonResponse } from "../helpers/mock-fetch.ts";

const PREVIEW = {
  operation: "update",
  table: "orders",
  total_rows: 1,
  truncated: false,
  redacted_columns: ["api_secret"],
  rows: [{
    pk: "101",
    changed_columns: ["status", "api_secret"],
    before: { status: "pending", api_secret: "[REDACTED]" },
    after: { status: "cancelled", api_secret: "[REDACTED]" },
  }],
};

describe("Block 2B Cloud contract", () => {
  it("maps masked_columns and sends tenant headers on retrieve", async () => {
    const { fetch, calls } = createMockFetch(() => jsonResponse(200, {
      rows: [{ id: 101, customer_email: "a***@acme.com" }],
      truncated: false,
      masked_columns: ["customer_email"],
      trace_id: "trace-1",
    }));
    const client = new ClaixClient({
      apiKey: "claix-cloud-test-key",
      mode: "core",
      baseUrl: "http://127.0.0.1:8787",
      fetch,
    });
    const result = await client.retrieve({
      agent: "acme-portal",
      route: "order-contact",
      variables: { order_id: 101 },
      tenantId: 10,
      tenantConf: { rules: [] },
    });
    expect(result.maskedColumns).toEqual(["customer_email"]);
    expect(calls[0]?.headers["x-claix-tenant-vars"]).toBe(JSON.stringify({ tenant_id: 10 }));
    expect(calls[0]?.headers["x-claix-tenant-conf"]).toBe(JSON.stringify({ rules: [] }));
  });

  it("keeps planSummary on plan_guard denies", async () => {
    const { fetch } = createMockFetch(() => jsonResponse(200, {
      allowed: false,
      verdict: "deny",
      code: "full_table_scan_blocked",
      reason: "scan",
      plan_summary: { scan_type: "SCAN", index_used: null, estimated_rows: 8, total_cost: null },
    }));
    const client = new ClaixClient({ apiKey: "claix-cloud-test-key", fetch });
    const decision = await client.guard.check({ sql: "UPDATE orders SET notes = 'x' WHERE external_ref = 'a'" });
    expect(decision.planSummary?.scanType).toBe("SCAN");
    try {
      await client.guard.execute({ sql: "UPDATE orders SET notes = 'x' WHERE external_ref = 'a'" });
      throw new Error("expected deny");
    } catch (error) {
      expect(error).toBeInstanceOf(ClaixPolicyDeniedError);
      expect((error as ClaixPolicyDeniedError).decision).toMatchObject({
        code: "full_table_scan_blocked",
        planSummary: { scanType: "SCAN" },
      });
    }
  });

  it("previews a write and refuses dryRun on execute without calling the executor", async () => {
    const { fetch, calls } = createMockFetch(() => jsonResponse(200, {
      allowed: true,
      verdict: "allow",
      executed: false,
      dry_run: true,
      expected_row_count: 1,
      changes_preview: PREVIEW,
      plan_summary: { scan_type: "SEARCH", index_used: "sqlite_autoindex_orders_1", estimated_rows: 1, total_cost: null },
    }));
    const client = new ClaixClient({ apiKey: "claix-cloud-test-key", fetch });
    const preview = await client.guard.preview({
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = $1",
      params: [101],
    });
    expect(calls[0]?.body).toMatchObject({ dry_run: true });
    expect(preview.dryRun).toBe(true);
    expect(preview.executed).toBe(false);
    expect(preview.changesPreview?.rows[0]?.before).toEqual({ status: "pending", api_secret: "[REDACTED]" });
    expect(preview.changesPreview?.redactedColumns).toEqual(["api_secret"]);

    const executor = vi.fn();
    await expect(client.guard.execute({
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = $1",
      params: [101],
      dryRun: true,
      executor,
    })).rejects.toBeInstanceOf(ClaixConfigError);
    expect(executor).toHaveBeenCalledTimes(0);
    expect(calls).toHaveLength(1);

    await expect(client.guard.check({
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = $1",
      dryRun: true,
      decisionId: "6c0d1e2f-3a4b-4567-89ab-cdef01234567",
    })).rejects.toBeInstanceOf(ClaixConfigError);
    expect(calls).toHaveLength(1);
  });

  it("maps rollback verify statuses and apply 409 frontier errors", async () => {
    const { fetch } = createMockFetch((call) => {
      if (call.method === "GET") {
        return jsonResponse(200, {
          id: "1a2b3c4d",
          decision_id: "1a2b3c4d-5e6f-4789-a012-3456789abcde",
          status: "captured",
          table: "orders",
          operation: "update",
          row_count: 1,
          expires_at: "2026-12-31T12:00:00Z",
          expired: false,
        });
      }
      if (call.url.endsWith("/verify")) {
        return jsonResponse(200, {
          id: "1a2b3c4d",
          status: "invariant_drifted",
          drifted: [["i:101"]],
          failed_invariants: [{ name: "no_refund_issued", pk: "i:101" }],
          rows: 1,
          table: "orders",
          can_revert: false,
        });
      }
      if (call.url.includes("expired")) {
        return jsonResponse(409, { error: "rollback_expired", message: "expired", expires_at: "2026-12-01T00:00:00Z" });
      }
      return jsonResponse(409, {
        error: "rollback_invariant_drifted",
        message: "invariant",
        drifted: [["101"]],
        failed_invariants: [{ name: "no_refund_issued", pk: "101" }],
      });
    });
    const client = new ClaixClient({ apiKey: "claix-cloud-test-key", fetch });
    const shown = await client.rollback.get("1a2b3c4d");
    expect(shown.expiresAt).toBe("2026-12-31T12:00:00Z");
    expect(shown.expired).toBe(false);
    const verified = await client.rollback.verify("1a2b3c4d");
    expect(verified.status).toBe("invariant_drifted");
    expect(verified.driftedPks).toEqual(["101"]);
    expect(verified.failedInvariants).toEqual([{ name: "no_refund_issued", pk: "101" }]);
    await expect(client.rollback.apply("1a2b3c4d")).rejects.toMatchObject({
      name: "ClaixRollbackInvariantDriftError",
      failedInvariants: [{ name: "no_refund_issued", pk: "101" }],
    });
    await expect(client.rollback.apply("expired")).rejects.toBeInstanceOf(ClaixRollbackExpiredError);
    await expect(client.rollback.apply("1a2b3c4d")).rejects.toBeInstanceOf(ClaixRollbackInvariantDriftError);
  });
});
