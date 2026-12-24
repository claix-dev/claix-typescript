import type { ClaixClient } from "./client.js";
import type { GuardCheckInput, GuardExecuteResult, GuardExecutor } from "./types.js";

/** Alias kept for callers that used the previous helper name. */
export async function executeGuardedWrite<TResult = unknown>(
  client: ClaixClient,
  input: GuardCheckInput & { executor?: GuardExecutor<TResult> },
): Promise<GuardExecuteResult<TResult>> {
  return client.guard.execute(input);
}

export type GuardedWriteTx = {
  query: (sql: string, params?: unknown[]) => Promise<{ rowCount?: number | null; affectedRows?: number | null }>;
};
