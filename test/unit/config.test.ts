import { describe, expect, it } from "vitest";
import { ClaixClient } from "../../src/client.ts";
import { ClaixConfigError } from "../../src/errors.ts";
import { resolveMode } from "../../src/config.ts";

describe("mode resolution", () => {
  it("defaults to cloud when no baseUrl is given", () => {
    expect(resolveMode("auto", undefined)).toBe("cloud");
  });

  it("selects cloud for official and supabase hosts", () => {
    expect(resolveMode("auto", "https://www.claix.dev")).toBe("cloud");
    expect(resolveMode("auto", "https://claix.dev")).toBe("cloud");
    expect(resolveMode("auto", "https://abcd.supabase.co/functions/v1")).toBe("cloud");
  });

  it("selects core for loopback and custom hosts", () => {
    expect(resolveMode("auto", "http://127.0.0.1:8787")).toBe("core");
    expect(resolveMode("auto", "http://localhost:8787")).toBe("core");
    expect(resolveMode("auto", "https://claix.internal.example")).toBe("core");
  });

  it("honors an explicit mode", () => {
    expect(resolveMode("core", "https://www.claix.dev")).toBe("core");
    expect(resolveMode("cloud", "http://127.0.0.1:8787")).toBe("cloud");
  });
});

describe("constructor validation", () => {
  it("requires apiKey in cloud mode", () => {
    expect(() => new ClaixClient({ mode: "cloud" })).toThrow(ClaixConfigError);
  });

  it("requires apiKey in core mode because claix serve always checks CLAIX_API_KEY", () => {
    expect(() => new ClaixClient({ mode: "core", baseUrl: "http://127.0.0.1:8787" })).toThrow(ClaixConfigError);
  });
});
