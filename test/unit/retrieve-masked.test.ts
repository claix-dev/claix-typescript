import { describe, expect, it } from "vitest";
import { normalizeRetrieve } from "../../src/normalize.ts";

describe("normalizeRetrieve masked_columns", () => {
  it("maps top-level masked_columns onto maskedColumns", () => {
    const result = normalizeRetrieve({
      user_ask: [{ question: "email", format: null }],
      ia_response: [{ rows: [{ customer_email: "a***@acme.com" }], truncated: false }],
      masked_columns: ["customer_email"],
      log_id: "log-1",
    });
    expect(result.maskedColumns).toEqual(["customer_email"]);
    expect(result.rows).toEqual([{ customer_email: "a***@acme.com" }]);
  });

  it("collects masked_columns from raw ia_response items", () => {
    const result = normalizeRetrieve({
      ia_response: [{
        rows: [{ customer_email: "a***@acme.com" }],
        truncated: false,
        masked_columns: ["customer_email"],
      }],
    });
    expect(result.maskedColumns).toEqual(["customer_email"]);
  });

  it("omits maskedColumns when the response does not include the field", () => {
    const result = normalizeRetrieve({
      ia_response: [{ rows: [{ id: 1 }], truncated: false }],
    });
    expect(result.maskedColumns).toBeUndefined();
  });
});
