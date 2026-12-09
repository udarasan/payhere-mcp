#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { PayHereClient, loadConfig } from "./payhere.js";

const cfg = loadConfig();
const ph = new PayHereClient(cfg);

const server = new McpServer({ name: "payhere-mcp", version: "0.1.0" });

const ok = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }],
});

const READ = { readOnlyHint: true, openWorldHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

function writesGuard(confirm: boolean): string | null {
  if (!cfg.writesEnabled) {
    return "Write tools are disabled. Set PAYHERE_ENABLE_WRITES=true to allow them.";
  }
  if (!confirm) {
    return "Not executed. Show the user exactly what will happen and call again with confirm=true only after they approve.";
  }
  return null;
}

// ---------- Read-only tools ----------

server.registerTool(
  "search_payments_by_order_id",
  {
    description:
      "Look up successful PayHere payments by the merchant order_id. PayHere has no list-all endpoint, so an order_id is required. An order ID may not be unique, so several payments can come back.",
    inputSchema: { order_id: z.string().min(1).describe("Order ID sent to PayHere at checkout") },
    annotations: READ,
  },
  async ({ order_id }) => {
    try {
      return ok(await ph.searchPaymentsByOrderId(order_id));
    } catch (e) {
      return fail(e);
    }
  }
);

server.registerTool(
  "list_subscriptions",
  {
    description: "List all recurring-billing subscriptions (ACTIVE, COMPLETED or FAILED) on this PayHere account.",
    inputSchema: {
      status: z
        .enum(["ACTIVE", "COMPLETED", "FAILED"])
        .optional()
        .describe("Filter client-side by status"),
    },
    annotations: READ,
  },
  async ({ status }) => {
    try {
      const res = await ph.listSubscriptions();
      if (status && Array.isArray(res.data)) {
        res.data = res.data.filter((s: any) => s.status === status);
      }
      return ok(res);
    } catch (e) {
      return fail(e);
    }
  }
);

server.registerTool(
  "get_subscription_payments",
  {
    description: "List the payments charged under one subscription.",
    inputSchema: { subscription_id: z.number().int().positive() },
    annotations: READ,
  },
  async ({ subscription_id }) => {
    try {
      return ok(await ph.getSubscriptionPayments(subscription_id));
    } catch (e) {
      return fail(e);
    }
  }
);

// ---------- Write tools (gated) ----------

server.registerTool(
  "retry_subscription",
  {
    description:
      "Retry charging a FAILED subscription. This charges the customer's saved payment method. Requires writes enabled and confirm=true.",
    inputSchema: {
      subscription_id: z.number().int().positive(),
      confirm: z.boolean().default(false).describe("Must be true, set only after explicit user approval"),
    },
    annotations: WRITE,
  },
  async ({ subscription_id, confirm }) => {
    const blocked = writesGuard(confirm);
    if (blocked) return fail(blocked);
    try {
      const res = await ph.retrySubscription(subscription_id);
      ph.audit("retry_subscription", { subscription_id }, "ok");
      return ok(res);
    } catch (e) {
      ph.audit("retry_subscription", { subscription_id }, `error: ${(e as Error).message}`);
      return fail(e);
    }
  }
);

server.registerTool(
  "cancel_subscription",
  {
    description:
      "Cancel a subscription. Requires writes enabled and confirm=true. Fails if it is already cancelled or completed.",
    inputSchema: {
      subscription_id: z.number().int().positive(),
      confirm: z.boolean().default(false).describe("Must be true, set only after explicit user approval"),
    },
    annotations: WRITE,
  },
  async ({ subscription_id, confirm }) => {
    const blocked = writesGuard(confirm);
    if (blocked) return fail(blocked);
    try {
      const res = await ph.cancelSubscription(subscription_id);
      ph.audit("cancel_subscription", { subscription_id }, "ok");
      return ok(res);
    } catch (e) {
      ph.audit("cancel_subscription", { subscription_id }, `error: ${(e as Error).message}`);
      return fail(e);
    }
  }
);

server.registerTool(
  "refund_payment",
  {
    description:
      "Refund a payment, fully or partially. MOVES MONEY and cannot be assumed reversible. Requires writes enabled and confirm=true. If PAYHERE_MAX_REFUND is set, amount is mandatory and must not exceed it.",
    inputSchema: {
      payment_id: z.string().min(1),
      description: z.string().min(3).describe("Reason for the refund"),
      amount: z.number().positive().optional().describe("Partial refund amount; omit for a full refund"),
      confirm: z.boolean().default(false).describe("Must be true, set only after explicit user approval"),
    },
    annotations: WRITE,
  },
  async ({ payment_id, description, amount, confirm }) => {
    const blocked = writesGuard(confirm);
    if (blocked) return fail(blocked);
    if (cfg.maxRefund !== undefined) {
      if (amount === undefined) {
        return fail(`A refund cap (${cfg.maxRefund}) is set, so 'amount' is required.`);
      }
      if (amount > cfg.maxRefund) {
        return fail(`Refund amount ${amount} exceeds the configured cap ${cfg.maxRefund}.`);
      }
    }
    try {
      const res = await ph.refundPayment(payment_id, description, amount);
      ph.audit("refund_payment", { payment_id, amount, description }, "ok");
      return ok(res);
    } catch (e) {
      ph.audit("refund_payment", { payment_id, amount, description }, `error: ${(e as Error).message}`);
      return fail(e);
    }
  }
);

// stdout carries the protocol, so log to stderr only.
console.error(
  `payhere-mcp ready (env=${cfg.env}, writes=${cfg.writesEnabled ? "ENABLED" : "disabled"})`
);
await server.connect(new StdioServerTransport());
