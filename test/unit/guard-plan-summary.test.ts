import { describe, expect, it } from "vitest";
import { ClaixPolicyDeniedError } from "../../src/errors.ts";
import { normalizeDecision } from "../../src/normalize.ts";

describe("normalizeDecision plan_summary", () => {
  it("maps plan_summary onto planSummary and keeps the four deny codes", () => {
    const decision = normalizeDecision({
      allowed: false,
      verdict: "deny",
      code: "full_table_scan_blocked",
      reason: "This write would scan public.orders without a usable index.",
      plan_summary: {
        scan_type: "Seq Scan",
        index_used: null,
        estimated_rows: 2000,
        total_cost: 42.5,
      },
    });
    expect(decision.code).toBe("full_table_scan_blocked");
    expect(decision.planSummary).toEqual({
      scanType: "Seq Scan",
      indexUsed: null,
      estimatedRows: 2000,
      totalCost: 42.5,
    });
  });

  it("keeps planSummary on unindexed_foreign_key_blocked", () => {
    const decision = normalizeDecision({
      allowed: false,
      code: "unindexed_foreign_key_blocked",
      reason: "Inbound foreign key plan_notes.order_id has no supporting index prefix.",
      plan_summary: { scan_type: "Index Scan", index_used: "plan_orders_pkey", estimated_rows: 1, total_cost: 8.3 },
    });
    expect(decision.planSummary?.indexUsed).toBe("plan_orders_pkey");
    const error = new ClaixPolicyDeniedError(decision.reason ?? "denied", {
      code: decision.code ?? undefined,
      decision,
    });
    expect((error.decision as { planSummary?: { scanType: string } }).planSummary?.scanType).toBe("Index Scan");
  });

  it("documents the other plan deny codes", () => {
    for (const code of ["estimated_rows_exceeded", "plan_cost_exceeded"]) {
      expect(normalizeDecision({ allowed: false, code, plan_summary: { scan_type: "ALL" } }).code).toBe(code);
    }
  });
});
