// End-to-end test: mock PayHere HTTP server + real MCP client over stdio.
import http from "node:http";
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

let tokenCalls = 0;
let expireNext = false;
const seen: { method: string; url: string; body: string }[] = [];

const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    seen.push({ method: req.method!, url: req.url!, body });
    const send = (o: unknown) => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(o));
    };
    if (req.url === "/oauth/token") {
      const expected = "Basic " + Buffer.from("app:secret").toString("base64");
      if (req.headers.authorization !== expected) return send({ error: "invalid_client" });
      tokenCalls++;
      return send({ access_token: `tok${tokenCalls}`, token_type: "bearer", expires_in: 599, scope: "SANDBOX" });
    }
    if (expireNext) {
      expireNext = false;
      return send({ error: "invalid_token", error_description: "expired" });
    }
    if (req.url!.startsWith("/payment/search")) {
      return req.url!.includes("NONE")
        ? send({ status: -1, msg: "No payments found", data: null })
        : send({ status: 1, msg: "Success", data: [{ payment_id: "320032", order_id: "ORD1", status: "RECEIVED", amount: 100 }] });
    }
    if (req.url === "/subscription")
      return send({ status: 1, msg: "Success", data: [{ subscription_id: 1, status: "ACTIVE" }, { subscription_id: 2, status: "FAILED" }] });
    if (req.url === "/subscription/1/payments") return send({ status: 1, msg: "Success", data: [{ payment_id: "9" }] });
    if (req.url === "/subscription/cancel") return send({ status: -1, msg: "Subscription is already cancelled.", data: null });
    if (req.url === "/subscription/retry") return send({ status: 1, msg: "Recurring payment charged successfully", data: null });
    if (req.url === "/payment/refund") return send({ status: 1, msg: "Successfully processed the refund", data: 77 });
    res.statusCode = 404;
    send({ status: -1, msg: "not found" });
  });
});

await new Promise<void>((r) => mock.listen(0, r));
const port = (mock.address() as any).port;
const AUDIT = "/tmp/payhere-audit-test.log";
rmSync(AUDIT, { force: true });

async function connect(extra: Record<string, string>) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: ["dist/server.js"],
      env: {
        PATH: process.env.PATH!,
        PAYHERE_APP_ID: "app",
        PAYHERE_APP_SECRET: "secret",
        PAYHERE_BASE_URL: `http://127.0.0.1:${port}`,
        ...extra,
      },
    })
  );
  return client;
}
const text = (r: any) => r.content[0].text as string;

// ---- Run 1: writes disabled (default) ----
let c = await connect({});
const tools = (await c.listTools()).tools.map((t) => t.name).sort();
assert.deepEqual(tools, [
  "cancel_subscription", "get_subscription_payments", "list_subscriptions",
  "refund_payment", "retry_subscription", "search_payments_by_order_id",
]);

let r: any = await c.callTool({ name: "search_payments_by_order_id", arguments: { order_id: "ORD1" } });
assert.equal(JSON.parse(text(r)).data[0].payment_id, "320032");

r = await c.callTool({ name: "search_payments_by_order_id", arguments: { order_id: "NONE" } });
assert.ok(!r.isError, "no-records must be an empty result, not an error");
assert.deepEqual(JSON.parse(text(r)).data, []);

r = await c.callTool({ name: "list_subscriptions", arguments: { status: "FAILED" } });
assert.deepEqual(JSON.parse(text(r)).data.map((s: any) => s.subscription_id), [2]);

r = await c.callTool({ name: "refund_payment", arguments: { payment_id: "1", description: "test", confirm: true } });
assert.ok(r.isError && /disabled/.test(text(r)), "writes must be off by default");

// Token reuse + refresh on invalid_token
const before = tokenCalls;
expireNext = true;
r = await c.callTool({ name: "get_subscription_payments", arguments: { subscription_id: 1 } });
assert.ok(!r.isError, text(r));
assert.equal(tokenCalls, before + 1, "should refresh token once after invalid_token");
await c.close();

// ---- Run 2: writes enabled, refund cap, audit log ----
c = await connect({ PAYHERE_ENABLE_WRITES: "true", PAYHERE_MAX_REFUND: "500", PAYHERE_AUDIT_LOG: AUDIT });

r = await c.callTool({ name: "refund_payment", arguments: { payment_id: "320032", description: "dup charge", amount: 100 } });
assert.ok(r.isError && /confirm/.test(text(r)), "confirm must be required");

r = await c.callTool({ name: "refund_payment", arguments: { payment_id: "320032", description: "dup charge", amount: 900, confirm: true } });
assert.ok(r.isError && /cap/.test(text(r)), "cap must be enforced");

r = await c.callTool({ name: "refund_payment", arguments: { payment_id: "320032", description: "dup charge", confirm: true } });
assert.ok(r.isError && /required/.test(text(r)), "amount required when cap set");

r = await c.callTool({ name: "refund_payment", arguments: { payment_id: "320032", description: "dup charge", amount: 100, confirm: true } });
assert.ok(!r.isError, text(r));
const refundReq = seen.filter((s) => s.url === "/payment/refund").pop()!;
assert.deepEqual(JSON.parse(refundReq.body), { payment_id: "320032", description: "dup charge", amount: 100 });

r = await c.callTool({ name: "cancel_subscription", arguments: { subscription_id: 1, confirm: true } });
assert.ok(r.isError && /already cancelled/.test(text(r)), "PayHere error msg must surface");

r = await c.callTool({ name: "retry_subscription", arguments: { subscription_id: 2, confirm: true } });
assert.ok(!r.isError);
await c.close();

const audit = readFileSync(AUDIT, "utf8").trim().split("\n").map((l) => JSON.parse(l));
assert.deepEqual(audit.map((a) => a.action), ["refund_payment", "cancel_subscription", "retry_subscription"]);
assert.ok(audit[1].outcome.startsWith("error"));

mock.close();
console.log("ALL E2E CHECKS PASSED");
