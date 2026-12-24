import { ClaixConfigError } from "./errors.js";

/** Guard and Core accept a positional array. Named maps are expanded in key order. */
export function normalizeParams(params: unknown[] | Record<string, unknown> | undefined): unknown[] | undefined {
  if (params === undefined) return undefined;
  if (Array.isArray(params)) return params;
  if (params && typeof params === "object") {
    return Object.keys(params).map((key) => params[key]);
  }
  throw new ClaixConfigError("params must be an array or an object of named values.");
}

export function tenantVarsOf(input: {
  tenantId?: string | number;
  tenantVars?: Record<string, string | number | Array<string | number>>;
}): Record<string, string | number | Array<string | number>> | undefined {
  if (input.tenantVars) return input.tenantVars;
  if (input.tenantId !== undefined) return { tenant_id: input.tenantId };
  return undefined;
}
