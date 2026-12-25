export type ClaixErrorOptions = {
  statusCode?: number;
  code?: string;
  requestId?: string | null;
  details?: unknown;
  payload?: unknown;
};

const SECRET_PATTERN = /(clx_[A-Za-z0-9._-]+|claix[_-][A-Za-z0-9._-]+|Bearer\s+\S+|x-api-key["']?\s*[:=]\s*["']?[^"',\s]+)/gi;

export function redactSecrets(value: string): string {
  return value.replace(SECRET_PATTERN, "[REDACTED]");
}

export function maskKey(value: string | null | undefined): string {
  if (!value) return "[REDACTED]";
  if (value.length <= 8) return "clx_***";
  return `${value.slice(0, 4)}***`;
}

export class ClaixError extends Error {
  readonly statusCode?: number;
  readonly code?: string;
  readonly requestId?: string | null;
  readonly details?: unknown;
  readonly payload?: unknown;

  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(redactSecrets(message));
    this.name = "ClaixError";
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.requestId = options.requestId ?? null;
    this.details = options.details;
    this.payload = options.payload;
  }
}

export class ClaixConfigError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixConfigError";
  }
}

export class ClaixAuthError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixAuthError";
  }
}

export class ClaixAuthenticationError extends ClaixAuthError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixAuthenticationError";
  }
}

export class ClaixPolicyDeniedError extends ClaixError {
  readonly decision: unknown;
  readonly violations: unknown;

  constructor(message: string, options: ClaixErrorOptions & { decision?: unknown; violations?: unknown } = {}) {
    super(message, options);
    this.name = "ClaixPolicyDeniedError";
    this.decision = options.decision;
    this.violations = options.violations;
  }
}

export class ClaixApprovalRequiredError extends ClaixError {
  readonly decisionId: string | null;
  readonly decision: unknown;

  constructor(message: string, options: ClaixErrorOptions & { decisionId?: string | null; decision?: unknown } = {}) {
    super(message, options);
    this.name = "ClaixApprovalRequiredError";
    this.decisionId = options.decisionId ?? null;
    this.decision = options.decision;
  }
}

export class ClaixApprovalDriftError extends ClaixError {
  readonly decision: unknown;

  constructor(message: string, options: ClaixErrorOptions & { decision?: unknown } = {}) {
    super(message, options);
    this.name = "ClaixApprovalDriftError";
    this.decision = options.decision;
  }
}

export class ClaixRollbackDriftError extends ClaixError {
  readonly driftedPks: string[];

  constructor(message: string, options: ClaixErrorOptions & { driftedPks?: string[] } = {}) {
    super(message, options);
    this.name = "ClaixRollbackDriftError";
    this.driftedPks = options.driftedPks ?? [];
  }
}

export class ClaixRollbackInvariantDriftError extends ClaixRollbackDriftError {
  readonly failedInvariants: Array<{ name: string; pk: string }>;

  constructor(
    message: string,
    options: ClaixErrorOptions & { driftedPks?: string[]; failedInvariants?: Array<{ name: string; pk: string }> } = {},
  ) {
    super(message, options);
    this.name = "ClaixRollbackInvariantDriftError";
    this.failedInvariants = options.failedInvariants ?? [];
  }
}

export class ClaixConflictError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixConflictError";
  }
}

export class ClaixRollbackExpiredError extends ClaixConflictError {
  readonly expiresAt: string | null;

  constructor(message: string, options: ClaixErrorOptions & { expiresAt?: string | null } = {}) {
    super(message, options);
    this.name = "ClaixRollbackExpiredError";
    this.expiresAt = options.expiresAt ?? null;
  }
}

export class ClaixRollbackStateError extends ClaixConflictError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixRollbackStateError";
  }
}

export class ClaixForbiddenError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixForbiddenError";
  }
}

export class ClaixRateLimitError extends ClaixError {
  readonly retryAfter?: number;

  constructor(message: string, options: ClaixErrorOptions & { retryAfter?: number } = {}) {
    super(message, options);
    this.name = "ClaixRateLimitError";
    this.retryAfter = options.retryAfter;
  }
}

export class ClaixTimeoutError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixTimeoutError";
  }
}

export class ClaixConnectionError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixConnectionError";
  }
}

export class ClaixValidationError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixValidationError";
  }
}

export class ClaixNotFoundError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixNotFoundError";
  }
}

export class ClaixAPIError extends ClaixError {
  constructor(message: string, options: ClaixErrorOptions = {}) {
    super(message, options);
    this.name = "ClaixAPIError";
  }
}

export function flattenDriftedPks(drifted: unknown): string[] {
  if (!Array.isArray(drifted)) return [];
  const out: string[] = [];
  for (const item of drifted) {
    if (Array.isArray(item)) {
      const text = item.map((part) => (part == null ? "NULL" : publicPk(String(part)))).join(",");
      if (text) out.push(text);
    } else if (item != null) {
      out.push(publicPk(String(item)));
    }
  }
  return out;
}

function publicPk(value: string): string {
  return /^(?:i|r):/.test(value) ? value.slice(2) : value;
}

export function normalizeFailedInvariants(value: unknown): Array<{ name: string; pk: string }> {
  if (!Array.isArray(value)) return [];
  const out: Array<{ name: string; pk: string }> = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.name !== "string" || !row.name) continue;
    const pk = row.pk == null ? "" : publicPk(String(row.pk));
    out.push({ name: row.name, pk });
  }
  return out;
}
