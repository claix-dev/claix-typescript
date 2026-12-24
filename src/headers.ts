import { tenantVarsOf } from "./params.js";
import type { TenantInput } from "./types.js";

export function tenantHeaders(input: TenantInput): Record<string, string> {
  const headers: Record<string, string> = {};
  const vars = tenantVarsOf(input);
  if (vars) headers["x-claix-tenant-vars"] = JSON.stringify(vars);
  if (input.tenantConf !== undefined) headers["x-claix-tenant-conf"] = JSON.stringify(input.tenantConf);
  if (input.actorId) headers["x-claix-actor-id"] = input.actorId;
  return headers;
}

export function tenantBody(input: TenantInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const vars = tenantVarsOf(input);
  if (vars) body.tenant_vars = vars;
  if (input.tenantConf !== undefined) body.tenant_conf = input.tenantConf;
  return body;
}
