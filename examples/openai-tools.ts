/**
 * OpenAI function-calling tools. tenantId is injected from the server session.
 * Pure MCP clients can also run `npx @claix-dev/core mcp`.
 */
import { Claix, ClaixApprovalRequiredError } from "claix-ai";

export const openaiTools = [
  {
    type: "function" as const,
    function: {
      name: "retrieve_order",
      description: "Read one order for the signed-in tenant. Masked PII columns appear on maskedColumns.",
      parameters: {
        type: "object",
        properties: { orderId: { type: "integer" } },
        required: ["orderId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "cancel_order",
      description: "Cancel one pending order after Guard allows it.",
      parameters: {
        type: "object",
        properties: { orderId: { type: "integer" } },
        required: ["orderId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "rollback_write",
      description: "Apply a stored compare-and-swap rollback.",
      parameters: {
        type: "object",
        properties: { rollbackId: { type: "string" } },
        required: ["rollbackId"],
        additionalProperties: false,
      },
    },
  },
];

export async function runOpenAiTool(
  session: { tenantId: number; userId: string },
  name: string,
  args: { orderId?: number; rollbackId?: string },
) {
  const claix = new Claix({
    apiKey: process.env.CLAIX_API_KEY,
    adminKey: process.env.CLAIX_ADMIN_KEY,
    baseUrl: process.env.CLAIX_BASE_URL,
    connectionId: process.env.CLAIX_CONNECTION_ID,
  });

  if (name === "retrieve_order") {
    return claix.retrieve({
      agent: "acme-portal",
      route: "order-status",
      variables: { order_id: args.orderId },
      tenantId: session.tenantId,
      actorId: session.userId,
    });
  }
  if (name === "preview_cancel") {
    return claix.guard.preview({
      sql: "UPDATE orders SET status = ?, notes = ? WHERE id = ?",
      params: ["cancelled", "cancelled_by_agent", args.orderId],
      tenantId: session.tenantId,
      actorId: session.userId,
    });
  }
  if (name === "cancel_order") {
    try {
      return await claix.guard.execute({
        sql: "UPDATE orders SET status = ?, notes = ? WHERE id = ?",
        params: ["cancelled", "cancelled_by_agent", args.orderId],
        tenantId: session.tenantId,
        actorId: session.userId,
      });
    } catch (error) {
      if (error instanceof ClaixApprovalRequiredError) {
        const decision = error.decision as { changesPreview?: unknown } | undefined;
        return { paused: true, decisionId: error.decisionId, changesPreview: decision?.changesPreview ?? null };
      }
      throw error;
    }
  }
  if (name === "rollback_write") {
    const rollbackId = String(args.rollbackId);
    const verified = await claix.rollback.verify(rollbackId);
    if (!verified.canRevert) return { ...verified, failedInvariants: verified.failedInvariants };
    return claix.rollback.apply(rollbackId, { tenantId: session.tenantId });
  }
  throw new Error(`Unknown tool ${name}`);
}
