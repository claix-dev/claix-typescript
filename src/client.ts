import {
  DEFAULT_TIMEOUT_MS,
  readEnv,
  resolveMode,
  resolveOrigin,
  SDK_VERSION,
  type ResolvedConfig,
} from "./config.js";
import {
  ClaixApprovalDriftError,
  ClaixApprovalRequiredError,
  ClaixConfigError,
  ClaixPolicyDeniedError,
  flattenDriftedPks,
  maskKey,
  normalizeFailedInvariants,
} from "./errors.js";
import { tenantBody, tenantHeaders } from "./headers.js";
import { normalizeChangesPreview, normalizeDecision, normalizeRetrieve } from "./normalize.js";
import { normalizeParams } from "./params.js";
import { cloudPath, corePath, Transport, type FetchLike } from "./transport.js";
import type {
  ApprovalRecord,
  ClaixMode,
  GuardCheckInput,
  GuardDecision,
  GuardExecuteResult,
  GuardExecutor,
  HealthResult,
  RequestOptions,
  ResolvedMode,
  RetrieveInput,
  RetrieveResult,
  RollbackApplyResult,
  RollbackCapabilities,
  RollbackGetOptions,
  RollbackGetResult,
  RollbackVerifyResult,
} from "./types.js";

export const DEFAULT_API_BASE_URL = "https://www.claix.dev";
export const DEFAULT_ORIGIN = "https://www.claix.dev";

export type ClaixClientOptions = {
  apiKey?: string;
  adminKey?: string;
  connectionId?: string;
  baseUrl?: string;
  origin?: string;
  mode?: ClaixMode;
  timeout?: number;
  maxRetries?: number;
  fetch?: FetchLike;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export class ClaixClient {
  readonly mode: ResolvedMode;
  readonly baseUrl: string;
  readonly origin: string;
  readonly timeout: number;
  readonly maxRetries: number;
  readonly connectionId: string | null;
  readonly version = SDK_VERSION;

  readonly #apiKey: string | null;
  readonly #adminKey: string | null;
  readonly #config: ResolvedConfig;
  readonly #transport: Transport;

  constructor(options: ClaixClientOptions = {}) {
    const envBase = readEnv("CLAIX_BASE_URL");
    const baseUrl = options.baseUrl ?? options.origin ?? envBase;
    const mode = resolveMode(options.mode ?? "auto", baseUrl);
    const resolved = resolveOrigin(mode, baseUrl);
    const apiKey = options.apiKey ?? readEnv("CLAIX_API_KEY") ?? null;
    const adminKey = options.adminKey ?? readEnv("CLAIX_ADMIN_KEY") ?? null;
    if (mode === "cloud" && !apiKey) {
      throw new ClaixConfigError("Missing Claix API key. Pass apiKey or set CLAIX_API_KEY.");
    }
    if (mode === "core" && !apiKey) {
      throw new ClaixConfigError("claix-core requires CLAIX_API_KEY (at least 16 characters). Pass apiKey or set CLAIX_API_KEY.");
    }
    this.mode = mode;
    this.baseUrl = resolved.origin;
    this.origin = resolved.origin;
    this.timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = options.maxRetries ?? 0;
    this.connectionId = options.connectionId ?? readEnv("CLAIX_CONNECTION_ID") ?? null;
    this.#apiKey = apiKey;
    this.#adminKey = adminKey;
    this.#config = {
      mode,
      origin: resolved.origin,
      apiKey,
      adminKey,
      connectionId: this.connectionId,
      timeout: this.timeout,
      maxRetries: this.maxRetries,
      cloudStyle: resolved.cloudStyle,
    };
    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw new ClaixConfigError("A global fetch implementation is required (Node 18+, or pass fetch in the constructor).");
    }
    this.#transport = new Transport(this.#config, fetchImpl.bind(globalThis));
  }

  get apiKeyMasked(): string {
    return maskKey(this.#apiKey);
  }

  toJSON(): Record<string, unknown> {
    return {
      mode: this.mode,
      baseUrl: this.baseUrl,
      timeout: this.timeout,
      maxRetries: this.maxRetries,
      connectionId: this.connectionId,
      apiKey: this.apiKeyMasked,
      adminKey: this.#adminKey ? maskKey(this.#adminKey) : null,
    };
  }

  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `ClaixClient ${JSON.stringify(this.toJSON())}`;
  }

  async health(options: RequestOptions = {}): Promise<HealthResult> {
    if (this.mode !== "core") {
      throw new ClaixConfigError("health() is available on claix-core (GET /health). Claix Cloud does not expose that route.");
    }
    const payload = await this.#transport.request({
      method: "GET",
      path: corePath("health"),
      timeout: options.timeout,
      signal: options.signal,
      retryable: true,
      auth: "none",
    });
    const body = asRecord(payload);
    return { ok: body.ok === true, version: typeof body.version === "string" ? body.version : null, raw: payload };
  }

  async status(options: RequestOptions = {}): Promise<unknown> {
    if (this.mode !== "core") {
      throw new ClaixConfigError("status() is available on claix-core (GET /status).");
    }
    return this.#transport.request({
      method: "GET",
      path: corePath("status"),
      timeout: options.timeout,
      signal: options.signal,
      retryable: true,
      auth: "agent",
    });
  }

  retrieve = Object.assign(
    <TRow = Record<string, unknown>>(input: RetrieveInput): Promise<RetrieveResult<TRow>> => this.retrieveCall<TRow>(input),
    {
      ask: (
        agent: string,
        questions: RetrieveInput["questions"],
        options: Omit<RetrieveInput, "agent" | "questions"> = {},
      ): Promise<RetrieveResult> => this.retrieveCall({ ...options, agent, questions }),
    },
  );

  private async retrieveCall<TRow = Record<string, unknown>>(input: RetrieveInput): Promise<RetrieveResult<TRow>> {
    const agent = input.agent?.trim();
    if (!agent) throw new ClaixConfigError("retrieve() needs an agent name. HTTP Retrieve is POST /retrieve/{agent}.");
    if (this.mode === "cloud" && input.route) {
      throw new ClaixConfigError("Claix Cloud Retrieve currently accepts questions, not a direct route call. Use questions, or point the client at claix-core.");
    }
    if (!input.route && !input.question && !(input.questions && input.questions.length)) {
      throw new ClaixConfigError("retrieve() needs route+variables (claix-core) or question/questions. Agent-supplied SQL is not an HTTP Retrieve field.");
    }
    const body: Record<string, unknown> = { ...tenantBody(input) };
    if (input.route) {
      body.route = input.route;
      body.variables = input.variables ?? {};
      if (input.question) body.question = input.question;
      if (input.format) body.format = input.format;
    } else if (input.questions) {
      body.questions = input.questions;
      if (input.format) body.format = input.format;
    } else {
      body.question = input.question;
      if (input.format) body.format = input.format;
    }
    if (input.explain) body.explain = true;
    const path = this.mode === "cloud" ? cloudPath(this.#config, "retrieve", agent) : corePath("retrieve", agent);
    const payload = await this.#transport.request({
      method: "POST",
      path,
      json: body,
      headers: tenantHeaders(input),
      timeout: input.timeout,
      signal: input.signal,
      retryable: true,
      auth: "agent",
    });
    return normalizeRetrieve<TRow>(payload);
  }

  readonly guard = {
    check: (input: GuardCheckInput | string, maybe?: Omit<GuardCheckInput, "sql">) => this.checkSql(input, maybe),
    preview: (input: GuardCheckInput | string, maybe?: Omit<GuardCheckInput, "sql">) => {
      const request: GuardCheckInput = typeof input === "string" ? { sql: input, ...(maybe ?? {}) } : input;
      return this.checkSql({ ...request, dryRun: true });
    },
    execute: <TResult = unknown>(input: GuardCheckInput & { executor?: GuardExecutor<TResult> }) => this.executeGuarded(input),
    redeem: (decisionId: string, input: Omit<GuardCheckInput, "decisionId">) => this.checkSql({ ...input, decisionId }),
  };

  readonly approvals = {
    list: (status?: string, options: RequestOptions = {}) => this.listApprovals(status, options),
    get: (id: string, options: RequestOptions = {}) => this.getApproval(id, options),
    approve: (id: string, note?: string, options: RequestOptions = {}) => this.decideApproval(id, "approve", note, options),
    reject: (id: string, note?: string, options: RequestOptions = {}) => this.decideApproval(id, "reject", note, options),
  };

  readonly rollback = {
    get: (rollbackId: string, options: RollbackGetOptions = {}) => this.rollbackGet(rollbackId, options),
    getSql: async (rollbackId: string, options: RollbackGetOptions = {}) => {
      const shown = await this.rollbackGet(rollbackId, { ...options, includeSql: true });
      return shown.sql;
    },
    verify: (rollbackId: string, options: RequestOptions = {}) => this.rollbackVerify(rollbackId, options),
    apply: (rollbackId: string, options: RequestOptions & { tenantId?: string | number; tenantVars?: GuardCheckInput["tenantVars"]; actorId?: string } = {}) =>
      this.rollbackApply(rollbackId, options),
    capabilities: (options: RequestOptions = {}) => this.rollbackCapabilities(options),
  };

  async executeGuardedWrite<TResult = unknown>(input: GuardCheckInput & { executor?: GuardExecutor<TResult> }): Promise<GuardExecuteResult<TResult>> {
    return this.executeGuarded(input);
  }

  private async checkSql(input: GuardCheckInput | string, maybe?: Omit<GuardCheckInput, "sql">): Promise<GuardDecision> {
    const request: GuardCheckInput = typeof input === "string" ? { sql: input, ...(maybe ?? {}) } : input;
    const sql = request.sql?.trim();
    if (!sql) throw new ClaixConfigError("sql is required.");
    if (request.dryRun === true && request.decisionId) {
      throw new ClaixConfigError("dryRun cannot be combined with decisionId. Preview the write, or redeem the approval, not both.");
    }
    const body: Record<string, unknown> = { sql };
    const params = normalizeParams(request.params);
    if (params !== undefined) body.params = params;
    if (request.decisionId) body.decision_id = request.decisionId;
    if (request.dryRun === true) body.dry_run = true;
    const connectionId = request.connectionId ?? this.connectionId;
    if (this.mode === "cloud" && connectionId) body.connection_id = connectionId;
    const path = this.mode === "cloud" ? cloudPath(this.#config, "check") : corePath("check");
    const payload = await this.#transport.request({
      method: "POST",
      path,
      json: body,
      headers: tenantHeaders(request),
      timeout: request.timeout,
      signal: request.signal,
      retryable: false,
      auth: "agent",
    });
    return normalizeDecision(payload);
  }

  private async executeGuarded<TResult>(input: GuardCheckInput & { executor?: GuardExecutor<TResult> }): Promise<GuardExecuteResult<TResult>> {
    if (input.dryRun === true) {
      throw new ClaixConfigError("guard.execute() cannot run a dry run. Use guard.preview() or guard.check({ dryRun: true }).");
    }
    const decision = await this.checkSql(input);
    if (decision.dryRun) {
      throw new ClaixConfigError("Guard returned dry_run: true. Use guard.preview() or guard.check({ dryRun: true }); execute() will not call a local executor.");
    }
    if (decision.code === "approval_state_drift") {
      throw new ClaixApprovalDriftError(decision.reason ?? "The approved rows changed before redeem.", {
        code: decision.code,
        decision,
        requestId: decision.decisionId,
      });
    }
    if (decision.status === "needs_approval") {
      throw new ClaixApprovalRequiredError(decision.reason ?? "A person must approve this write.", {
        code: decision.code ?? "needs_approval",
        decisionId: decision.decisionId,
        decision,
        requestId: decision.decisionId,
      });
    }
    if (!decision.allowed || decision.status === "deny") {
      throw new ClaixPolicyDeniedError(decision.reason ?? "Guard denied the write.", {
        code: decision.code ?? undefined,
        decision,
        violations: decision.violations,
        requestId: decision.decisionId,
      });
    }
    if (decision.executed) {
      return {
        executedBy: "claix",
        decision,
        affectedRowCount: decision.affectedRowCount,
        rollbackId: decision.rollbackId,
        result: undefined,
      };
    }
    if (!input.executor) {
      throw new ClaixConfigError(
        "This Guard is check-only (execute_on_allow is false), so Claix did not run the write. Enable execute_on_allow on the rule, or pass an executor callback.",
      );
    }
    const result = await input.executor(input.sql, input.params, decision);
    return {
      executedBy: "client",
      decision,
      affectedRowCount: decision.expectedRowCount,
      rollbackId: decision.rollbackId,
      result,
    };
  }

  private requireCoreApprovals(): void {
    if (this.mode !== "core") {
      throw new ClaixConfigError(
        "Approval list/approve/reject are claix-core operator routes (CLAIX_ADMIN_KEY). On Claix Cloud a person approves in Slack or the dashboard; the agent then redeems decision_id with guard.redeem() or guard.check({ decisionId }).",
      );
    }
  }

  private async listApprovals(status: string | undefined, options: RequestOptions): Promise<ApprovalRecord[]> {
    this.requireCoreApprovals();
    const query = status ? `?status=${encodeURIComponent(status)}` : "";
    const payload = await this.#transport.request({
      method: "GET",
      path: `${corePath("approvals")}${query}`,
      timeout: options.timeout,
      signal: options.signal,
      retryable: true,
      auth: "admin",
    });
    const items = Array.isArray(asRecord(payload).approvals) ? asRecord(payload).approvals as unknown[] : [];
    return items.map((item) => this.normalizeApproval(item));
  }

  private async getApproval(id: string, options: RequestOptions): Promise<ApprovalRecord> {
    this.requireCoreApprovals();
    const payload = await this.#transport.request({
      method: "GET",
      path: `${corePath("approvals", id)}`,
      timeout: options.timeout,
      signal: options.signal,
      retryable: true,
      auth: "admin",
    });
    return this.normalizeApproval(asRecord(payload).approval ?? payload);
  }

  private async decideApproval(id: string, action: "approve" | "reject", note: string | undefined, options: RequestOptions): Promise<ApprovalRecord> {
    this.requireCoreApprovals();
    const payload = await this.#transport.request({
      method: "POST",
      path: `${corePath("approvals", id)}/${action}`,
      json: note ? { note } : {},
      timeout: options.timeout,
      signal: options.signal,
      retryable: false,
      auth: "admin",
    });
    return this.normalizeApproval(asRecord(payload).approval ?? payload);
  }

  private normalizeApproval(value: unknown): ApprovalRecord {
    const row = asRecord(value);
    return {
      id: String(row.id ?? ""),
      status: String(row.status ?? ""),
      operation: typeof row.operation === "string" ? row.operation : null,
      table: typeof row.table === "string" ? row.table : null,
      reason: typeof row.reason === "string" ? row.reason : null,
      rows: typeof row.rows === "number" ? row.rows : null,
      sql: typeof row.sql === "string" ? row.sql : null,
      changesPreview: normalizeChangesPreview(row.changes_preview),
      raw: value,
    };
  }

  private async rollbackGet(rollbackId: string, options: RollbackGetOptions): Promise<RollbackGetResult> {
    const id = rollbackId.trim();
    if (!id) throw new ClaixConfigError("rollbackId is required.");
    const includeSql = options.includeSql !== false;
    const path = this.mode === "cloud" ? cloudPath(this.#config, "get", id) : corePath("get", id);
    const query = includeSql ? "?include_sql=1" : "?include_sql=0";
    const payload = await this.#transport.request({
      method: "GET",
      path: `${path}${query}`,
      timeout: options.timeout,
      signal: options.signal,
      retryable: true,
      auth: "agent",
    });
    const body = asRecord(payload);
    return {
      id: String(body.id ?? id),
      decisionId: String(body.decision_id ?? id),
      status: String(body.status ?? ""),
      table: typeof body.table === "string" ? body.table : null,
      operation: typeof body.operation === "string" ? body.operation : null,
      rowCount: typeof body.row_count === "number" ? body.row_count : 0,
      expectedRowCount: typeof body.expected_row_count === "number" ? body.expected_row_count : null,
      createdAt: typeof body.created_at === "string" ? body.created_at : null,
      expiresAt: typeof body.expires_at === "string" ? body.expires_at : null,
      expired: body.expired === true,
      appliedAt: typeof body.applied_at === "string" ? body.applied_at : null,
      sqlAvailable: body.sql_available === true || typeof body.sql === "string",
      sql: typeof body.sql === "string" ? body.sql : null,
      allowApply: typeof body.allow_apply === "boolean" ? body.allow_apply : null,
      scope: typeof body.scope === "string" ? body.scope : null,
      raw: payload,
    };
  }

  private async rollbackVerify(rollbackId: string, options: RequestOptions): Promise<RollbackVerifyResult> {
    const id = rollbackId.trim();
    if (!id) throw new ClaixConfigError("rollbackId is required.");
    const path = this.mode === "cloud" ? cloudPath(this.#config, "verify", id) : corePath("verify", id);
    const payload = await this.#transport.request({
      method: "POST",
      path,
      json: {},
      timeout: options.timeout,
      signal: options.signal,
      retryable: true,
      auth: "agent",
    });
    const body = asRecord(payload);
    const status = String(body.status ?? "");
    return {
      id: String(body.id ?? id),
      decisionId: String(body.decision_id ?? id),
      status,
      canRevert: status === "ready_to_revert",
      driftedPks: flattenDriftedPks(body.drifted),
      failedInvariants: normalizeFailedInvariants(body.failed_invariants),
      rows: typeof body.rows === "number" ? body.rows : 0,
      table: typeof body.table === "string" ? body.table : null,
      scope: typeof body.scope === "string" ? body.scope : null,
      expiresAt: typeof body.expires_at === "string" ? body.expires_at : null,
      expired: body.expired === true || status === "expired",
      raw: payload,
    };
  }

  private async rollbackApply(
    rollbackId: string,
    options: RequestOptions & { tenantId?: string | number; tenantVars?: GuardCheckInput["tenantVars"]; actorId?: string },
  ): Promise<RollbackApplyResult> {
    const id = rollbackId.trim();
    if (!id) throw new ClaixConfigError("rollbackId is required.");
    const path = this.mode === "cloud" ? cloudPath(this.#config, "apply", id) : corePath("apply", id);
    const payload = await this.#transport.request({
      method: "POST",
      path,
      json: {},
      headers: tenantHeaders(options),
      timeout: options.timeout,
      signal: options.signal,
      retryable: false,
      auth: this.mode === "core" ? "admin" : "agent",
    });
    const body = asRecord(payload);
    return {
      ok: true,
      decisionId: String(body.decision_id ?? id),
      id: String(body.id ?? id),
      status: "applied",
      rows: typeof body.rows === "number" ? body.rows : 0,
      raw: payload,
    };
  }

  private async rollbackCapabilities(options: RequestOptions): Promise<RollbackCapabilities> {
    if (this.mode !== "cloud") {
      throw new ClaixConfigError("rollback.capabilities() is a Claix Cloud route (GET /rollback/capabilities). On claix-core read GET /status.");
    }
    const payload = await this.#transport.request({
      method: "GET",
      path: cloudPath(this.#config, "capabilities"),
      timeout: options.timeout,
      signal: options.signal,
      retryable: true,
      auth: "agent",
    });
    const body = asRecord(payload);
    return {
      allowApply: body.allow_apply === true,
      executeOnAllow: body.execute_on_allow === true,
      raw: payload,
    };
  }
}

export { ClaixClient as Claix };
