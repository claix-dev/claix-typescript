import type {
  ChangesPreview,
  ChangesPreviewRow,
  GuardDecision,
  GuardPlanSummary,
  GuardRollbackSummary,
  GuardViolation,
  RetrieveResult,
} from "./types.js";

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function columnsOf(rows: Record<string, unknown>[]): string[] {
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) seen.add(key);
  }
  return [...seen];
}

function rowsFrom(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter((item) => item && typeof item === "object" && !Array.isArray(item)) as Record<string, unknown>[];
  }
  const record = asRecord(value);
  if (Array.isArray(record.rows)) return rowsFrom(record.rows);
  return [];
}

export function normalizeRetrieve<TRow = Record<string, unknown>>(payload: unknown): RetrieveResult<TRow> {
  const body = asRecord(payload);
  const requestId = asString(body.trace_id) ?? asString(body.log_id);
  let rows: Record<string, unknown>[] = [];
  let truncated = body.truncated === true;
  let answers: unknown[] | null = null;

  if (Array.isArray(body.rows)) {
    rows = rowsFrom(body.rows);
  } else if (Array.isArray(body.ia_response)) {
    answers = body.ia_response;
    const collected: Record<string, unknown>[] = [];
    for (const item of body.ia_response) {
      const record = asRecord(item);
      if (Array.isArray(record.rows)) {
        collected.push(...rowsFrom(record.rows));
        if (record.truncated === true) truncated = true;
      }
    }
    rows = collected;
  }

  const maskedColumns = maskedColumnsOf(body);

  return {
    rows: rows as TRow[],
    rowCount: rows.length,
    columns: columnsOf(rows),
    truncated,
    requestId,
    traceId: requestId,
    route: asString(body.route),
    answers,
    ...(maskedColumns ? { maskedColumns } : {}),
    raw: payload,
  };
}

function maskedColumnsOf(body: Record<string, unknown>): string[] | undefined {
  const direct = stringList(body.masked_columns);
  if (direct) return direct;
  if (!Array.isArray(body.ia_response)) return undefined;
  const found = new Set<string>();
  for (const item of body.ia_response) {
    const record = asRecord(item);
    for (const name of stringList(record.masked_columns) ?? []) found.add(name);
  }
  return found.size > 0 ? [...found].sort((left, right) => left.localeCompare(right)) : undefined;
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return names.length > 0 ? names : undefined;
}

function normalizeViolation(value: unknown): GuardViolation {
  const row = asRecord(value);
  return {
    guardId: asString(row.guard_id),
    guardName: asString(row.guard_name),
    ruleId: asString(row.rule_id),
    ruleTitle: asString(row.rule_title),
    code: asString(row.code),
    message: asString(row.message),
    guard_id: asString(row.guard_id),
    guard_name: asString(row.guard_name),
    rule_id: asString(row.rule_id),
    rule_title: asString(row.rule_title),
  };
}

function normalizeRollback(value: unknown): GuardRollbackSummary | null {
  if (!value || typeof value !== "object") return null;
  const row = asRecord(value);
  return {
    status: asString(row.status) ?? "unknown",
    id: asString(row.id) ?? undefined,
    path: asString(row.path) ?? undefined,
    scope: asString(row.scope) ?? undefined,
    rows: asNumber(row.rows) ?? asNumber(row.row_count) ?? undefined,
    rowCount: asNumber(row.row_count) ?? asNumber(row.rows) ?? undefined,
    bytes: asNumber(row.bytes) ?? undefined,
    stored: typeof row.stored === "boolean" ? row.stored : undefined,
    pushed: typeof row.pushed === "boolean" ? row.pushed : undefined,
    expiresAt: asString(row.expires_at),
  };
}

export function normalizeDecision(payload: unknown): GuardDecision {
  const body = asRecord(payload);
  const verdict = asString(body.verdict);
  const needsApproval = body.needs_approval === true || verdict === "needs_approval";
  const allowed = body.allowed === true;
  const status: GuardDecision["status"] = needsApproval ? "needs_approval" : allowed ? "allow" : "deny";
  const violations = Array.isArray(body.violations) ? body.violations.map(normalizeViolation) : [];
  const rollback = normalizeRollback(body.rollback);
  const executed = body.executed === true;
  return {
    allowed,
    status,
    executed,
    expectedRowCount: asNumber(body.expected_row_count) ?? asNumber(body.affected_rows),
    affectedRowCount: executed ? (asNumber(body.affected_row_count) ?? asNumber(body.expected_row_count)) : asNumber(body.affected_row_count),
    decisionId: asString(body.decision_id),
    rollbackId: rollback?.id ?? asString(body.decision_id),
    code: asString(body.code),
    reason: asString(body.reason),
    message: asString(body.reason) ?? asString(body.message),
    operation: asString(body.operation),
    table: asString(body.table),
    violations,
    matchedRule: violations.find((item) => item.ruleId) ?? violations[0] ?? null,
    rollback,
    needsApproval,
    requestId: asString(body.decision_id),
    planSummary: normalizePlanSummary(body.plan_summary),
    dryRun: body.dry_run === true,
    changesPreview: normalizeChangesPreview(body.changes_preview),
    raw: payload,
  };
}

export function normalizeChangesPreview(value: unknown): ChangesPreview | null {
  const row = asRecord(value);
  const operation = asString(row.operation);
  const table = asString(row.table);
  if (operation !== "insert" && operation !== "update" && operation !== "delete") return null;
  if (!table) return null;
  const rows = Array.isArray(row.rows) ? row.rows.map(normalizePreviewRow) : [];
  return {
    operation,
    table,
    totalRows: asNumber(row.total_rows) ?? rows.length,
    truncated: row.truncated === true,
    redactedColumns: stringList(row.redacted_columns) ?? [],
    rows,
  };
}

function normalizePreviewRow(value: unknown): ChangesPreviewRow {
  const row = asRecord(value);
  const changed = stringList(row.changed_columns);
  return {
    pk: previewPk(row.pk),
    ...(changed ? { changedColumns: changed } : {}),
    before: row.before && typeof row.before === "object" && !Array.isArray(row.before)
      ? row.before as Record<string, unknown>
      : null,
    after: row.after && typeof row.after === "object" && !Array.isArray(row.after)
      ? row.after as Record<string, unknown>
      : null,
  };
}

function previewPk(value: unknown): string | Record<string, unknown> | null {
  if (value == null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return String(value);
}

function normalizePlanSummary(value: unknown): GuardPlanSummary | null {
  const row = asRecord(value);
  const scanType = asString(row.scan_type);
  if (!scanType) return null;
  const unindexedForeignKey = asString(row.unindexed_foreign_key) ?? asString(row.inbound_fk);
  return {
    scanType,
    indexUsed: asString(row.index_used),
    estimatedRows: asNumber(row.estimated_rows),
    totalCost: asNumber(row.total_cost),
    ...(unindexedForeignKey ? { unindexedForeignKey } : {}),
  };
}
