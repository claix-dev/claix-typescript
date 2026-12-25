/**
 * Vercel AI SDK tools. tenantId comes from the authenticated server session
 * and is closed over here. It is not part of the Zod schema the model sees.
 *
 *   npm install claix-ai ai zod
 */
import { tool } from "ai";
import { z } from "zod";
import { Claix, ClaixApprovalRequiredError } from "claix-ai";

export function createClaixTools(session: { tenantId: number; userId: string }) {
  const claix = new Claix({
    apiKey: process.env.CLAIX_API_KEY,
    adminKey: process.env.CLAIX_ADMIN_KEY,
    baseUrl: process.env.CLAIX_BASE_URL,
    connectionId: process.env.CLAIX_CONNECTION_ID,
  });

  return {
    retrieveOrder: tool({
      description: "Read one order for the signed-in tenant.",
      inputSchema: z.object({ orderId: z.number().int() }),
      execute: async ({ orderId }) =>
        claix.retrieve({
          agent: "acme-portal",
          route: "order-status",
          variables: { order_id: orderId },
          tenantId: session.tenantId,
          actorId: session.userId,
        }),
    }),
    previewCancel: tool({
      description: "READ ONLY preview of cancelling one pending order. Does not write.",
      inputSchema: z.object({ orderId: z.number().int() }),
      execute: async ({ orderId }) =>
        claix.guard.preview({
          sql: "UPDATE orders SET status = ?, notes = ? WHERE id = ?",
          params: ["cancelled", "cancelled_by_agent", orderId],
          tenantId: session.tenantId,
          actorId: session.userId,
        }),
    }),
    cancelOrder: tool({
      description: "Cancel one pending order after Guard allows it.",
      inputSchema: z.object({ orderId: z.number().int() }),
      execute: async ({ orderId }) => {
        try {
          return await claix.guard.execute({
            sql: "UPDATE orders SET status = ?, notes = ? WHERE id = ?",
            params: ["cancelled", "cancelled_by_agent", orderId],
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
      },
    }),
    rollbackWrite: tool({
      description: "Apply a stored compare-and-swap rollback.",
      inputSchema: z.object({ rollbackId: z.string().min(1) }),
      execute: async ({ rollbackId }) => {
        const verified = await claix.rollback.verify(rollbackId);
        if (!verified.canRevert) return verified;
        return claix.rollback.apply(rollbackId, { tenantId: session.tenantId });
      },
    }),
  };
}
