import {
  ClaixAPIError,
  ClaixAuthError,
  ClaixConfigError,
  ClaixConflictError,
  ClaixConnectionError,
  ClaixError,
  ClaixForbiddenError,
  ClaixNotFoundError,
  ClaixPolicyDeniedError,
  ClaixRateLimitError,
  ClaixRollbackDriftError,
  ClaixRollbackExpiredError,
  ClaixRollbackInvariantDriftError,
  ClaixRollbackStateError,
  ClaixTimeoutError,
  ClaixValidationError,
  flattenDriftedPks,
  normalizeFailedInvariants,
  redactSecrets,
} from "./errors.js";
import { USER_AGENT, type ResolvedConfig } from "./config.js";

export type FetchLike = typeof fetch;

export type TransportRequest = {
  method: string;
  path: string;
  json?: unknown;
  headers?: Record<string, string>;
  timeout?: number;
  signal?: AbortSignal;
  retryable: boolean;
  auth: "agent" | "admin" | "none";
};

const RETRYABLE_STATUS = new Set([429, 502, 503]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelay(attempt: number, retryAfter?: number): number {
  if (retryAfter != null && Number.isFinite(retryAfter)) return Math.max(0, retryAfter) * 1000;
  return Math.min(4000, 250 * 2 ** attempt);
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function errorMessage(status: number, payload: unknown): { code?: string; message: string; requestId: string | null } {
  const body = asRecord(payload);
  const code = typeof body.error === "string" ? body.error : typeof body.code === "string" ? body.code : undefined;
  const detail = typeof body.message === "string"
    ? body.message
    : typeof body.detalle === "string"
      ? body.detalle
      : typeof body.error === "string"
        ? body.error
        : `Claix API error (HTTP ${status})`;
  const requestId = typeof body.trace_id === "string"
    ? body.trace_id
    : typeof body.log_id === "string"
      ? body.log_id
      : typeof body.decision_id === "string"
        ? body.decision_id
        : null;
  const message = code && detail && !detail.includes(code) ? `${code}: ${detail}` : detail;
  return { code, message: redactSecrets(message), requestId };
}

export function raiseForStatus(status: number, payload: unknown, headers?: Headers): void {
  if (status < 400) return;
  const { code, message, requestId } = errorMessage(status, payload);
  const options = { statusCode: status, code, requestId, payload, details: payload };
  if (status === 401) throw new ClaixAuthError(message, options);
  if (status === 403) {
    if (code === "rollback_apply_disabled" || code === "db_permission_denied") {
      throw new ClaixPolicyDeniedError(message, options);
    }
    if (code === "insufficient_scope" || code === "admin_disabled" || code === "missing_api_key" || code === "invalid_api_key") {
      throw new ClaixAuthError(message, options);
    }
    throw new ClaixForbiddenError(message, options);
  }
  if (status === 404) throw new ClaixNotFoundError(message, options);
  if (status === 409) {
    const body = asRecord(payload);
    if (code === "rollback_invariant_drifted") {
      throw new ClaixRollbackInvariantDriftError(message, {
        ...options,
        driftedPks: flattenDriftedPks(body.drifted),
        failedInvariants: normalizeFailedInvariants(body.failed_invariants),
      });
    }
    if (code === "rollback_expired") {
      throw new ClaixRollbackExpiredError(message, {
        ...options,
        expiresAt: typeof body.expires_at === "string" ? body.expires_at : null,
      });
    }
    if (code === "rollback_drifted") {
      throw new ClaixRollbackDriftError(message, { ...options, driftedPks: flattenDriftedPks(body.drifted) });
    }
    throw new ClaixRollbackStateError(message, options);
  }
  if (status === 429) {
    const header = headers?.get("Retry-After");
    const retryAfter = header ? Number(header) : undefined;
    throw new ClaixRateLimitError(message, { ...options, retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined });
  }
  if (status === 400 && (code === "dry_run_decision_conflict" || code === "invalid_dry_run")) {
    throw new ClaixConfigError(message, options);
  }
  if ([400, 402, 405, 410, 413, 422].includes(status)) throw new ClaixValidationError(message, options);
  if (status >= 500) throw new ClaixAPIError(message, options);
  throw new ClaixAPIError(message, options);
}

export class Transport {
  constructor(
    private readonly config: ResolvedConfig,
    private readonly fetchImpl: FetchLike,
  ) {}

  url(path: string): string {
    return `${this.config.origin}${path.startsWith("/") ? path : `/${path}`}`;
  }

  async request(input: TransportRequest): Promise<unknown> {
    const attempts = input.retryable ? this.config.maxRetries + 1 : 1;
    let lastError: ClaixError | undefined;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timeout = input.timeout ?? this.config.timeout;
      const timer = setTimeout(() => controller.abort(), timeout);
      const onAbort = () => controller.abort();
      input.signal?.addEventListener("abort", onAbort);
      try {
        const headers: Record<string, string> = {
          Accept: "application/json",
          "User-Agent": USER_AGENT,
          ...(input.headers ?? {}),
        };
        const key = input.auth === "admin"
          ? (this.config.adminKey ?? this.config.apiKey)
          : input.auth === "agent"
            ? this.config.apiKey
            : null;
        if (input.auth !== "none") {
          if (!key) {
            throw new ClaixAuthError(
              input.auth === "admin"
                ? "This operation needs the operator key. Pass adminKey or set CLAIX_ADMIN_KEY."
                : "Missing Claix API key. Pass apiKey or set CLAIX_API_KEY.",
            );
          }
          headers["x-api-key"] = key;
        }
        if (input.json !== undefined) headers["Content-Type"] = "application/json";
        const response = await this.fetchImpl(this.url(input.path), {
          method: input.method,
          headers,
          body: input.json !== undefined ? JSON.stringify(input.json) : undefined,
          signal: controller.signal,
        });
        const text = await response.text();
        let payload: unknown = {};
        if (text) {
          try {
            payload = JSON.parse(text);
          } catch {
            payload = { error: text };
          }
        }
        if (input.retryable && RETRYABLE_STATUS.has(response.status) && attempt < attempts - 1) {
          const header = response.headers.get("Retry-After");
          const retryAfter = header ? Number(header) : undefined;
          await sleep(retryDelay(attempt, Number.isFinite(retryAfter) ? retryAfter : undefined));
          continue;
        }
        raiseForStatus(response.status, payload, response.headers);
        return payload;
      } catch (error) {
        if (error instanceof ClaixError) {
          if (input.retryable && error instanceof ClaixRateLimitError && attempt < attempts - 1) {
            lastError = error;
            await sleep(retryDelay(attempt, error.retryAfter));
            continue;
          }
          throw error;
        }
        const aborted = (error instanceof Error && error.name === "AbortError") || input.signal?.aborted;
        lastError = aborted
          ? new ClaixTimeoutError(`Request timed out after ${timeout}ms`)
          : new ClaixConnectionError(`Connection error: ${redactSecrets((error as Error).message ?? "unknown")}`);
        if (!input.retryable || attempt >= attempts - 1) throw lastError;
        await sleep(retryDelay(attempt));
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener("abort", onAbort);
      }
    }
    throw lastError ?? new ClaixAPIError("Request failed after retries");
  }
}

export function cloudPath(
  config: ResolvedConfig,
  kind: "retrieve" | "check" | "apply" | "verify" | "get" | "capabilities",
  extra?: string,
): string {
  if (config.cloudStyle === "functions") {
    if (kind === "retrieve") return `/retrieve/${encodeURIComponent(extra ?? "")}`;
    if (kind === "check") return "/guard-check";
    if (kind === "capabilities") return "/guard-rollback-apply/capabilities";
    if (kind === "verify") return `/guard-rollback-verify/${encodeURIComponent(extra ?? "")}/verify`;
    if (kind === "get") return `/guard-rollback-verify/${encodeURIComponent(extra ?? "")}`;
    return `/guard-rollback-apply/${encodeURIComponent(extra ?? "")}/apply`;
  }
  if (kind === "retrieve") return `/retrieve/${encodeURIComponent(extra ?? "")}`;
  if (kind === "check") return "/check-sql";
  if (kind === "capabilities") return "/rollback/capabilities";
  if (kind === "verify") return `/rollback/${encodeURIComponent(extra ?? "")}/verify`;
  if (kind === "get") return `/rollback/${encodeURIComponent(extra ?? "")}`;
  return `/rollback/${encodeURIComponent(extra ?? "")}/apply`;
}

export function corePath(
  kind: "retrieve" | "check" | "apply" | "verify" | "get" | "health" | "status" | "approvals",
  extra?: string,
): string {
  if (kind === "retrieve") return `/retrieve/${encodeURIComponent(extra ?? "")}`;
  if (kind === "check") return "/check-sql";
  if (kind === "apply") return `/rollback/${encodeURIComponent(extra ?? "")}/apply`;
  if (kind === "verify") return `/rollback/${encodeURIComponent(extra ?? "")}/verify`;
  if (kind === "get") return `/rollback/${encodeURIComponent(extra ?? "")}`;
  if (kind === "health") return "/health";
  if (kind === "status") return "/status";
  return extra ? `/approvals/${encodeURIComponent(extra)}` : "/approvals";
}
