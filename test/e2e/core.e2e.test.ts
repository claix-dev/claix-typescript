import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ClaixClient } from "../../src/client.ts";
import {
  ClaixApprovalDriftError,
  ClaixApprovalRequiredError,
  ClaixConflictError,
  ClaixPolicyDeniedError,
  ClaixRollbackDriftError,
} from "../../src/errors.ts";
import {
  ADMIN_KEY,
  AGENT,
  AGENT_KEY,
  countCancelled,
  readOrder,
  startCore,
  stopCore,
  rekeyOrder,
  writeOrderNotes,
  type CoreHarness,
} from "./core-harness.ts";

describe("live claix-core", () => {
  let harness: CoreHarness;
  let client: ClaixClient;
  let rollback101 = "";
  let rollback102 = "";

  beforeAll(async () => {
    harness = await startCore();
    client = new ClaixClient({
      mode: "core",
      baseUrl: harness.baseUrl,
      apiKey: AGENT_KEY,
      adminKey: ADMIN_KEY,
      timeout: 20_000,
    });
  }, 60_000);

  afterAll(async () => {
    if (harness) await stopCore(harness);
  });

  it("retrieves a tenant-scoped order and hides customer_email", async () => {
    const own = await client.retrieve({
      agent: AGENT,
      route: "order-status",
      variables: { order_id: 101 },
      tenantId: 10,
    });
    expect(own.rowCount).toBe(1);
    expect(own.rows[0]).toMatchObject({ id: 101, tenant_id: 10, status: "pending" });
    expect(own.rows[0]).not.toHaveProperty("customer_email");
    expect(own.columns).not.toContain("customer_email");

    const other = await client.retrieve({
      agent: AGENT,
      route: "order-status",
      variables: { order_id: 201 },
      tenantId: 10,
    });
    expect(other.rowCount).toBe(0);
  });

  it("denies a mass cancel and a paid cancel, leaving SQLite unchanged", async () => {
    const before = countCancelled(harness.dbPath);
    const mass = await client.guard.check({
      sql: "UPDATE orders SET status = 'cancelled' WHERE tenant_id = 10 AND status = 'pending'",
      tenantId: 10,
    });
    expect(mass.status).toBe("deny");
    await expect(client.guard.execute({
      sql: "UPDATE orders SET status = 'cancelled' WHERE tenant_id = 10 AND status = 'pending'",
      tenantId: 10,
    })).rejects.toBeInstanceOf(ClaixPolicyDeniedError);

    const paid = await client.guard.check({
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = ?",
      params: [103],
      tenantId: 10,
    });
    expect(paid.status).toBe("deny");
    expect(countCancelled(harness.dbPath)).toBe(before);
    expect(readOrder(harness.dbPath, 103)?.status).toBe("paid");
  });

  it("executes one-row cancels with execute_on_allow and captures rollback", async () => {
    const executor = vi.fn();
    const first = await client.guard.execute({
      sql: "UPDATE orders SET status = 'cancelled', notes = 'cancelled_by_agent' WHERE id = ?",
      params: [101],
      tenantId: 10,
      executor,
    });
    expect(executor).toHaveBeenCalledTimes(0);
    expect(first.executedBy).toBe("claix");
    expect(first.decision.executed).toBe(true);
    expect(first.affectedRowCount).toBe(1);
    expect(first.rollbackId).toBeTruthy();
    rollback101 = first.rollbackId!;
    expect(readOrder(harness.dbPath, 101)?.status).toBe("cancelled");

    const second = await client.guard.execute({
      sql: "UPDATE orders SET status = 'cancelled', notes = 'cancelled_by_agent' WHERE id = ?",
      params: [102],
      tenantId: 10,
      executor,
    });
    expect(second.decision.executed).toBe(true);
    rollback102 = second.rollbackId!;
    expect(readOrder(harness.dbPath, 102)?.status).toBe("cancelled");

    const shown = await client.rollback.get(rollback101);
    expect(shown.decisionId).toBeTruthy();
    expect(shown.table).toMatch(/orders$/);
    expect(shown.operation).toBe("update");
    expect(shown.rowCount).toBe(1);
    expect(shown.status).toBe("captured");
  });

  it("fails apply closed after a human edit and restores an untouched row", async () => {
    writeOrderNotes(harness.dbPath, 101, "manual_vip_refund");
    const drifted = await client.rollback.verify(rollback101);
    expect(drifted.status).toBe("drifted");
    expect(drifted.canRevert).toBe(false);
    expect(drifted.driftedPks).toEqual(["101"]);
    try {
      await client.rollback.apply(rollback101);
      throw new Error("expected rollback drift");
    } catch (error) {
      expect(error).toBeInstanceOf(ClaixRollbackDriftError);
      expect((error as ClaixRollbackDriftError).driftedPks).toEqual(["101"]);
    }
    expect(readOrder(harness.dbPath, 101)?.notes).toBe("manual_vip_refund");

    const ready = await client.rollback.verify(rollback102);
    expect(ready.status).toBe("ready_to_revert");
    expect(ready.canRevert).toBe(true);
    expect(ready.driftedPks).toEqual([]);

    const applied = await client.rollback.apply(rollback102);
    expect(applied.status).toBe("applied");
    expect(readOrder(harness.dbPath, 102)).toMatchObject({ status: "pending", notes: "gift wrap" });
  });

  it("pauses on needs_approval, redeems after approve, and fails closed on approval_state_drift", async () => {
    const sql = "UPDATE orders SET notes = ? WHERE id = ?";
    let decisionId = "";
    try {
      await client.guard.execute({ sql, params: ["needs_human", 104], tenantId: 10, actorId: "e2e-agent" });
      throw new Error("expected needs_approval");
    } catch (error) {
      expect(error).toBeInstanceOf(ClaixApprovalRequiredError);
      decisionId = (error as ClaixApprovalRequiredError).decisionId ?? "";
    }
    expect(decisionId).toBeTruthy();
    await client.approvals.approve(decisionId, "ok");
    const redeemed = await client.guard.execute({
      sql,
      params: ["needs_human", 104],
      tenantId: 10,
      actorId: "e2e-agent",
      decisionId,
    });
    expect(redeemed.decision.allowed).toBe(true);
    expect(readOrder(harness.dbPath, 104)?.notes).toBe("needs_human");

    let driftId = "";
    try {
      await client.guard.execute({
        sql,
        params: ["needs_human", 105],
        tenantId: 10,
        actorId: "e2e-agent",
      });
      throw new Error("expected needs_approval");
    } catch (error) {
      expect(error).toBeInstanceOf(ClaixApprovalRequiredError);
      driftId = (error as ClaixApprovalRequiredError).decisionId ?? "";
    }
    await client.approvals.approve(driftId, "ok");
    // Core binds an approval to row count + primary-key hash, not to column values.
    rekeyOrder(harness.dbPath, 105, 905);
    await expect(client.guard.execute({
      sql,
      params: ["needs_human", 105],
      tenantId: 10,
      actorId: "e2e-agent",
      decisionId: driftId,
    })).rejects.toBeInstanceOf(ClaixApprovalDriftError);
    expect(readOrder(harness.dbPath, 905)?.id).toBe(905);
  });

  it("lets exactly one of ten concurrent applies succeed", async () => {
    const executed = await client.guard.execute({
      sql: "UPDATE orders SET status = 'cancelled', notes = 'race' WHERE id = ?",
      params: [102],
      tenantId: 10,
    });
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => client.rollback.apply(executed.rollbackId!)),
    );
    const ok = results.filter((item) => item.status === "fulfilled");
    const conflict = results.filter((item) => item.status === "rejected" && item.reason instanceof ClaixConflictError);
    expect(ok).toHaveLength(1);
    expect(conflict.length).toBe(9);
    expect(readOrder(harness.dbPath, 102)?.status).toBe("pending");
  });
});
