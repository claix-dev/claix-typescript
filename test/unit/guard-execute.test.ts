import { describe, expect, it, vi } from "vitest";
import { ClaixClient } from "../../src/client.ts";
import { ClaixApprovalRequiredError, ClaixConfigError, ClaixPolicyDeniedError } from "../../src/errors.ts";
import { createMockFetch, jsonResponse } from "../helpers/mock-fetch.ts";

function decision(overrides: Record<string, unknown>) {
  return {
    allowed: false,
    needs_approval: false,
    verdict: "deny",
    decision_id: "11111111-1111-4111-8111-111111111111",
    code: "rule_denied",
    reason: "denied",
    executed: false,
    violations: [],
    ...overrides,
  };
}

describe("guard.execute anti double-write", () => {
  it("does not call the local executor when Claix already executed", async () => {
    const { fetch } = createMockFetch(() => jsonResponse(200, decision({
      allowed: true,
      verdict: "allow",
      executed: true,
      expected_row_count: 1,
      affected_row_count: 1,
      rollback: { status: "ready", id: "abcd1234" },
    })));
    const client = new ClaixClient({ apiKey: "claix-test-agent-key", mode: "core", baseUrl: "http://127.0.0.1:8787", fetch });
    const executor = vi.fn();
    const result = await client.guard.execute({
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = ?",
      params: [101],
      tenantId: 10,
      executor,
    });
    expect(executor).toHaveBeenCalledTimes(0);
    expect(result.executedBy).toBe("claix");
    expect(result.decision.executed).toBe(true);
    expect(result.rollbackId).toBe("abcd1234");
  });

  it("calls the local executor once in check-only allow", async () => {
    const { fetch } = createMockFetch(() => jsonResponse(200, decision({
      allowed: true,
      verdict: "allow",
      executed: false,
      expected_row_count: 1,
    })));
    const client = new ClaixClient({ apiKey: "claix-test-agent-key", mode: "core", baseUrl: "http://127.0.0.1:8787", fetch });
    const executor = vi.fn(async () => ({ ok: true }));
    const result = await client.guard.execute({
      sql: "UPDATE orders SET status = 'cancelled' WHERE id = ?",
      executor,
    });
    expect(executor).toHaveBeenCalledTimes(1);
    expect(result.executedBy).toBe("client");
    expect(result.result).toEqual({ ok: true });
  });

  it("throws ClaixPolicyDeniedError and never calls the executor on deny", async () => {
    const { fetch } = createMockFetch(() => jsonResponse(200, decision({})));
    const client = new ClaixClient({ apiKey: "claix-test-agent-key", mode: "core", baseUrl: "http://127.0.0.1:8787", fetch });
    const executor = vi.fn();
    await expect(client.guard.execute({ sql: "DELETE FROM orders", executor })).rejects.toBeInstanceOf(ClaixPolicyDeniedError);
    expect(executor).toHaveBeenCalledTimes(0);
  });

  it("throws ClaixApprovalRequiredError with decisionId and never calls the executor", async () => {
    const { fetch } = createMockFetch(() => jsonResponse(200, decision({
      needs_approval: true,
      verdict: "needs_approval",
      code: "needs_approval",
      reason: "wait",
    })));
    const client = new ClaixClient({ apiKey: "claix-test-agent-key", mode: "core", baseUrl: "http://127.0.0.1:8787", fetch });
    const executor = vi.fn();
    try {
      await client.guard.execute({ sql: "UPDATE orders SET notes = 'needs_human' WHERE id = ?", params: [104], executor });
      throw new Error("expected approval error");
    } catch (error) {
      expect(error).toBeInstanceOf(ClaixApprovalRequiredError);
      expect((error as ClaixApprovalRequiredError).decisionId).toBe("11111111-1111-4111-8111-111111111111");
    }
    expect(executor).toHaveBeenCalledTimes(0);
  });

  it("throws ClaixConfigError when check-only allow has no executor", async () => {
    const { fetch } = createMockFetch(() => jsonResponse(200, decision({
      allowed: true,
      verdict: "allow",
      executed: false,
      expected_row_count: 1,
    })));
    const client = new ClaixClient({ apiKey: "claix-test-agent-key", mode: "core", baseUrl: "http://127.0.0.1:8787", fetch });
    await expect(client.guard.execute({ sql: "UPDATE orders SET status = 'cancelled' WHERE id = 101" })).rejects.toBeInstanceOf(ClaixConfigError);
  });
});
