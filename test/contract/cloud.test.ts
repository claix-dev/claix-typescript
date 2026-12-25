import { describe, expect, it } from "vitest";
import { ClaixClient } from "../../src/client.ts";
import { createMockFetch, jsonResponse } from "../helpers/mock-fetch.ts";

describe("Claix Cloud wire contract", () => {
  it("posts retrieve questions to https://www.claix.dev/retrieve/{agent} with x-api-key and tenant_vars", async () => {
    const { fetch, calls } = createMockFetch(() => jsonResponse(200, {
      user_ask: [{ question: "pending orders", format: null }],
      ia_response: [{ rows: [{ id: 101, tenant_id: 10, status: "pending" }], truncated: false }],
      log_id: "log-1",
    }));
    const client = new ClaixClient({
      apiKey: "claix-cloud-test-key",
      connectionId: "8f14e45f-ceea-4e6f-8b23-1e2d3c4b5a6f",
      fetch,
    });
    const result = await client.retrieve({
      agent: "acme-portal",
      questions: [{ question: "pending orders" }],
      tenantId: 10,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://www.claix.dev/retrieve/acme-portal");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers["x-api-key"]).toBe("claix-cloud-test-key");
    expect(calls[0]?.headers["x-claix-tenant-vars"]).toBe(JSON.stringify({ tenant_id: 10 }));
    expect(calls[0]?.body).toMatchObject({
      questions: [{ question: "pending orders" }],
      tenant_vars: { tenant_id: 10 },
    });
    expect(result.rows).toEqual([{ id: 101, tenant_id: 10, status: "pending" }]);
    expect(result.requestId).toBe("log-1");

    const withConf = await client.retrieve({
      agent: "acme-portal",
      questions: [{ question: "pending orders" }],
      tenantConf: { rules: [{ tables: ["orders"], any_of: [{ tenant_id: 10 }] }] },
    });
    expect(withConf.rowCount).toBe(1);
    expect(calls[1]?.headers["x-claix-tenant-conf"]).toBe(JSON.stringify({ rules: [{ tables: ["orders"], any_of: [{ tenant_id: 10 }] }] }));
    expect(calls[1]?.body).toMatchObject({
      tenant_conf: { rules: [{ tables: ["orders"], any_of: [{ tenant_id: 10 }] }] },
    });
  });

  it("posts guard.check to /check-sql with connection_id and decision_id", async () => {
    const { fetch, calls } = createMockFetch(() => jsonResponse(200, {
      allowed: true,
      needs_approval: false,
      verdict: "allow",
      decision_id: "1a2b3c4d-5e6f-4789-a012-3456789abcde",
      code: "allowed",
      reason: "ok",
      executed: true,
      expected_row_count: 1,
      affected_row_count: 1,
      rollback: { status: "ready", row_count: 1 },
      violations: [],
    }));
    const client = new ClaixClient({
      apiKey: "claix-cloud-test-key",
      connectionId: "8f14e45f-ceea-4e6f-8b23-1e2d3c4b5a6f",
      fetch,
    });
    const decision = await client.guard.check({
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = $1",
      params: [101],
      tenantId: 10,
      actorId: "agent-7",
      decisionId: "6c0d1e2f-3a4b-4567-89ab-cdef01234567",
    });
    expect(calls[0]?.url).toBe("https://www.claix.dev/check-sql");
    expect(calls[0]?.headers["x-api-key"]).toBe("claix-cloud-test-key");
    expect(calls[0]?.headers["x-claix-actor-id"]).toBe("agent-7");
    expect(calls[0]?.body).toEqual({
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = $1",
      params: [101],
      decision_id: "6c0d1e2f-3a4b-4567-89ab-cdef01234567",
      connection_id: "8f14e45f-ceea-4e6f-8b23-1e2d3c4b5a6f",
    });
    expect(decision.status).toBe("allow");
    expect(decision.executed).toBe(true);
    expect(decision.affectedRowCount).toBe(1);
  });

  it("gets rollback metadata and verifies READ ONLY over the public Cloud routes", async () => {
    const { fetch, calls } = createMockFetch((call) => {
      if (call.method === "GET" && call.url.includes("/rollback/1a2b3c4d")) {
        return jsonResponse(200, {
          id: "1a2b3c4d",
          decision_id: "1a2b3c4d-5e6f-4789-a012-3456789abcde",
          status: "captured",
          table: "orders",
          operation: "update",
          row_count: 1,
          expected_row_count: 1,
          created_at: "2026-12-24T12:00:00Z",
          expires_at: "2026-12-31T12:00:00Z",
          applied_at: null,
          sql_available: true,
          sql: "UPDATE orders SET status = 'pending' WHERE id = 101;",
          allow_apply: true,
          scope: "tenant",
        });
      }
      return jsonResponse(200, {
        id: "1a2b3c4d",
        decision_id: "1a2b3c4d-5e6f-4789-a012-3456789abcde",
        status: "drifted",
        drifted: [["101"]],
        rows: 1,
        table: "orders",
        scope: "tenant",
      });
    });
    const client = new ClaixClient({ apiKey: "claix-cloud-test-key", fetch });
    const shown = await client.rollback.get("1a2b3c4d-5e6f-4789-a012-3456789abcde");
    const verified = await client.rollback.verify("1a2b3c4d-5e6f-4789-a012-3456789abcde");
    expect(calls[0]?.url).toBe("https://www.claix.dev/rollback/1a2b3c4d-5e6f-4789-a012-3456789abcde?include_sql=1");
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.headers["x-api-key"]).toBe("claix-cloud-test-key");
    expect(calls[1]?.url).toBe("https://www.claix.dev/rollback/1a2b3c4d-5e6f-4789-a012-3456789abcde/verify");
    expect(calls[1]?.method).toBe("POST");
    expect(shown.table).toBe("orders");
    expect(shown.sql).toContain("UPDATE orders");
    expect(verified.status).toBe("drifted");
    expect(verified.canRevert).toBe(false);
    expect(verified.driftedPks).toEqual(["101"]);
  });

  it("posts rollback.apply to /rollback/{id}/apply and reads capabilities", async () => {
    const { fetch, calls } = createMockFetch((call) => {
      if (call.url.endsWith("/rollback/capabilities")) {
        return jsonResponse(200, { allow_apply: true, execute_on_allow: true });
      }
      return jsonResponse(200, {
        ok: true,
        decision_id: "1a2b3c4d-5e6f-4789-a012-3456789abcde",
        id: "1a2b3c4d",
        status: "applied",
        rows: 1,
      });
    });
    const client = new ClaixClient({ apiKey: "claix-cloud-test-key", fetch });
    const caps = await client.rollback.capabilities();
    const applied = await client.rollback.apply("1a2b3c4d-5e6f-4789-a012-3456789abcde");
    expect(calls[0]?.url).toBe("https://www.claix.dev/rollback/capabilities");
    expect(calls[0]?.method).toBe("GET");
    expect(calls[1]?.url).toBe("https://www.claix.dev/rollback/1a2b3c4d-5e6f-4789-a012-3456789abcde/apply");
    expect(calls[1]?.method).toBe("POST");
    expect(caps.allowApply).toBe(true);
    expect(applied.status).toBe("applied");
  });

  it("maps a 409 rollback_drifted apply into ClaixRollbackDriftError", async () => {
    const { fetch } = createMockFetch(() => jsonResponse(409, {
      error: "rollback_drifted",
      message: "The live rows no longer match the captured post-image.",
      drifted: [["101"]],
    }));
    const client = new ClaixClient({ apiKey: "claix-cloud-test-key", fetch });
    await expect(client.rollback.apply("1a2b3c4d")).rejects.toMatchObject({
      name: "ClaixRollbackDriftError",
      driftedPks: ["101"],
    });
  });
});
