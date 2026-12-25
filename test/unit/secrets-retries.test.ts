import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { ClaixClient } from "../../src/client.ts";
import { ClaixTimeoutError } from "../../src/errors.ts";
import { createMockFetch, jsonResponse } from "../helpers/mock-fetch.ts";

const SECRET = "claix-super-secret-agent-key-xyz";

describe("secret hygiene", () => {
  it("never prints the api key from inspect, JSON, or error strings", async () => {
    const { fetch } = createMockFetch(() => jsonResponse(401, { error: "invalid_api_key", message: "Invalid API key." }));
    const admin = "claix-super-secret-admin-key-xyz";
    const client = new ClaixClient({ apiKey: SECRET, adminKey: admin, mode: "core", baseUrl: "http://127.0.0.1:8787", fetch });
    expect(inspect(client)).not.toContain(SECRET);
    expect(inspect(client)).not.toContain(admin);
    expect(JSON.stringify(client)).not.toContain(SECRET);
    expect(JSON.stringify(client)).not.toContain(admin);
    expect(String(client)).not.toContain(SECRET);
    try {
      await client.guard.check({ sql: "UPDATE orders SET status = 'x' WHERE id = 1" });
      throw new Error("expected auth failure");
    } catch (error) {
      expect(String(error)).not.toContain(SECRET);
      expect((error as Error).stack ?? "").not.toContain(SECRET);
    }
  });
});

describe("retry policy", () => {
  it("does not retry guard.check after a timeout", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    };
    const client = new ClaixClient({
      apiKey: SECRET,
      mode: "core",
      baseUrl: "http://127.0.0.1:8787",
      fetch: fetchImpl,
      timeout: 20,
      maxRetries: 3,
    });
    await expect(client.guard.check({ sql: "UPDATE orders SET status = 'x' WHERE id = 1" })).rejects.toBeInstanceOf(ClaixTimeoutError);
    expect(calls).toBe(1);
  });

  it("does not retry rollback.apply after a timeout", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    };
    const client = new ClaixClient({
      apiKey: SECRET,
      adminKey: "claix-super-secret-admin-key",
      mode: "core",
      baseUrl: "http://127.0.0.1:8787",
      fetch: fetchImpl,
      timeout: 20,
      maxRetries: 3,
    });
    await expect(client.rollback.apply("abcd1234")).rejects.toBeInstanceOf(ClaixTimeoutError);
    expect(calls).toBe(1);
  });
});
