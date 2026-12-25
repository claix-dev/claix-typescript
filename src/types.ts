export type JsonRecord = Record<string, unknown>;

export type SqlParam = string | number | boolean | null;

export type ClaixMode = "auto" | "cloud" | "core";
export type ResolvedMode = "cloud" | "core";

export type TenantVars = Record<string, string | number | Array<string | number>>;

export type TenantInput = {
  tenantId?: string | number;
  tenantVars?: TenantVars;
  tenantConf?: unknown;
  actorId?: string;
};

export type RequestOptions = {
  timeout?: number;
  signal?: AbortSignal;
  connectionId?: string;
};

export type RetrieveQuestion = {
  question: string;
  format?: string;
};

export type RetrieveInput = TenantInput & RequestOptions & {
  agent: string;
  route?: string;
  variables?: Record<string, unknown>;
  question?: string;
  questions?: Array<string | RetrieveQuestion>;
  format?: string;
  explain?: boolean;
};

export type RetrieveResult<TRow = Record<string, unknown>> = {
  rows: TRow[];
  rowCount: number;
  columns: string[];
  truncated: boolean;
  requestId: string | null;
  traceId: string | null;
  route: string | null;
  answers: unknown[] | null;
  maskedColumns?: string[];
  raw: unknown;
};

export type GuardCheckInput = TenantInput & RequestOptions & {
  sql: string;
  params?: unknown[] | Record<string, unknown>;
  decisionId?: string;
  dryRun?: boolean;
  reason?: string;
  metadata?: Record<string, unknown>;
  agentId?: string;
};

export type GuardViolation = {
  guardId?: string | null;
  guardName?: string | null;
  ruleId?: string | null;
  ruleTitle?: string | null;
  code?: string | null;
  message?: string | null;
  guard_id?: string | null;
  guard_name?: string | null;
  rule_id?: string | null;
  rule_title?: string | null;
};

export type GuardRollbackSummary = {
  status: string;
  id?: string;
  path?: string;
  scope?: string;
  rows?: number;
  rowCount?: number;
  bytes?: number;
  stored?: boolean;
  pushed?: boolean;
  expiresAt?: string | null;
};

export type GuardPlanSummary = {
  scanType: string;
  indexUsed: string | null;
  estimatedRows: number | null;
  totalCost: number | null;
  unindexedForeignKey?: string | null;
};

export type ChangesPreviewRow = {
  pk: string | Record<string, unknown> | null;
  changedColumns?: string[];
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
};

export type ChangesPreview = {
  operation: "insert" | "update" | "delete";
  table: string;
  totalRows: number;
  truncated: boolean;
  redactedColumns: string[];
  rows: ChangesPreviewRow[];
};

export type FailedInvariant = {
  name: string;
  pk: string;
};

export type GuardDecision = {
  allowed: boolean;
  status: "allow" | "deny" | "needs_approval";
  executed: boolean;
  expectedRowCount: number | null;
  affectedRowCount: number | null;
  decisionId: string | null;
  rollbackId: string | null;
  code: string | null;
  reason: string | null;
  message: string | null;
  operation: string | null;
  table: string | null;
  violations: GuardViolation[];
  matchedRule: GuardViolation | null;
  rollback: GuardRollbackSummary | null;
  needsApproval: boolean;
  requestId: string | null;
  planSummary: GuardPlanSummary | null;
  dryRun: boolean;
  changesPreview: ChangesPreview | null;
  raw: unknown;
};

export type GuardExecuteResult<TResult = unknown> = {
  executedBy: "claix" | "client";
  decision: GuardDecision;
  affectedRowCount: number | null;
  rollbackId: string | null;
  result: TResult | undefined;
};

export type GuardExecutor<TResult = unknown> = (
  sql: string,
  params: unknown[] | Record<string, unknown> | undefined,
  decision: GuardDecision,
) => TResult | Promise<TResult>;

export type ApprovalRecord = {
  id: string;
  status: string;
  operation: string | null;
  table: string | null;
  reason: string | null;
  rows: number | null;
  sql: string | null;
  changesPreview: ChangesPreview | null;
  raw: unknown;
};

export type RollbackApplyResult = {
  ok: true;
  decisionId: string;
  id: string;
  status: "applied";
  rows: number;
  raw: unknown;
};

export type RollbackGetResult = {
  id: string;
  decisionId: string;
  status: string;
  table: string | null;
  operation: string | null;
  rowCount: number;
  expectedRowCount: number | null;
  createdAt: string | null;
  expiresAt: string | null;
  expired: boolean;
  appliedAt: string | null;
  sqlAvailable: boolean;
  sql: string | null;
  allowApply: boolean | null;
  scope: string | null;
  raw: unknown;
};

export type RollbackVerifyStatus =
  | "ready_to_revert"
  | "drifted"
  | "invariant_drifted"
  | "expired"
  | "write_not_applied"
  | "not_applied"
  | "applied"
  | string;

export type RollbackVerifyResult = {
  id: string;
  decisionId: string;
  status: RollbackVerifyStatus;
  canRevert: boolean;
  driftedPks: string[];
  failedInvariants: FailedInvariant[];
  rows: number;
  table: string | null;
  scope: string | null;
  expiresAt: string | null;
  expired: boolean;
  raw: unknown;
};

export type RollbackGetOptions = RequestOptions & {
  includeSql?: boolean;
};

export type RollbackCapabilities = {
  allowApply: boolean;
  executeOnAllow: boolean;
  raw: unknown;
};

export type HealthResult = {
  ok: boolean;
  version: string | null;
  raw: unknown;
};
