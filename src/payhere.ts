import { appendFileSync } from "node:fs";

export interface Config {
  appId: string;
  appSecret: string;
  env: "sandbox" | "live";
  baseUrl: string;
  writesEnabled: boolean;
  maxRefund?: number;
  auditLog?: string;
}

export function loadConfig(e: NodeJS.ProcessEnv = process.env): Config {
  const appId = e.PAYHERE_APP_ID;
  const appSecret = e.PAYHERE_APP_SECRET;
  if (!appId || !appSecret) {
    throw new Error("PAYHERE_APP_ID and PAYHERE_APP_SECRET are required");
  }
  const env = (e.PAYHERE_ENV ?? "sandbox") as "sandbox" | "live";
  if (env !== "sandbox" && env !== "live") {
    throw new Error("PAYHERE_ENV must be 'sandbox' or 'live'");
  }
  const baseUrl =
    e.PAYHERE_BASE_URL ??
    (env === "live"
      ? "https://www.payhere.lk/merchant/v1"
      : "https://sandbox.payhere.lk/merchant/v1");
  const maxRefund = e.PAYHERE_MAX_REFUND ? Number(e.PAYHERE_MAX_REFUND) : undefined;
  if (maxRefund !== undefined && !(maxRefund > 0)) {
    throw new Error("PAYHERE_MAX_REFUND must be a positive number");
  }
  return {
    appId,
    appSecret,
    env,
    baseUrl: baseUrl.replace(/\/$/, ""),
    writesEnabled: e.PAYHERE_ENABLE_WRITES === "true",
    maxRefund,
    auditLog: e.PAYHERE_AUDIT_LOG,
  };
}

/** PayHere allows 20 requests per 10 seconds on /merchant/v1/. Stay under it. */
class RateLimiter {
  private stamps: number[] = [];
  constructor(private max = 18, private windowMs = 10_000) {}
  async acquire(): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < this.windowMs);
      if (this.stamps.length < this.max) {
        this.stamps.push(now);
        return;
      }
      const wait = this.windowMs - (now - this.stamps[0]) + 25;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

export class PayHereError extends Error {
  constructor(message: string, public payhereStatus?: number) {
    super(message);
  }
}

export class PayHereClient {
  private token?: { value: string; expiresAt: number };
  private limiter = new RateLimiter();

  constructor(private cfg: Config) {}

  get config(): Config {
    return this.cfg;
  }

  private async getToken(force = false): Promise<string> {
    if (!force && this.token && Date.now() < this.token.expiresAt) {
      return this.token.value;
    }
    const basic = Buffer.from(`${this.cfg.appId}:${this.cfg.appSecret}`).toString("base64");
    await this.limiter.acquire();
    const res = await fetch(`${this.cfg.baseUrl}/oauth/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    const json: any = await res.json().catch(() => ({}));
    if (!json.access_token) {
      throw new PayHereError(
        `OAuth token request failed: ${json.error_description ?? json.msg ?? res.status}`
      );
    }
    // expires_in is shown as 599 in the docs; treat it as seconds, refresh early.
    const ttlMs = Math.max(30, Number(json.expires_in ?? 300) - 30) * 1000;
    this.token = { value: json.access_token, expiresAt: Date.now() + ttlMs };
    return this.token.value;
  }

  private async request(method: "GET" | "POST", path: string, body?: unknown, retry = true): Promise<any> {
    const token = await this.getToken();
    await this.limiter.acquire();
    const res = await fetch(`${this.cfg.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: any = await res.json().catch(() => ({}));
    // Token errors come back as {error, error_description}, not {status}.
    if (json.error === "invalid_token") {
      if (retry) {
        await this.getToken(true);
        return this.request(method, path, body, false);
      }
      throw new PayHereError(`Invalid token: ${json.error_description ?? ""}`);
    }
    return json;
  }

  /** Normalise PayHere's {status,msg,data} envelope. status 1 = success. */
  private unwrap(json: any, okStatuses = [1]): any {
    if (okStatuses.includes(json.status)) return json;
    throw new PayHereError(json.msg ?? "PayHere request failed", json.status);
  }

  async searchPaymentsByOrderId(orderId: string) {
    const json = await this.request("GET", `/payment/search?order_id=${encodeURIComponent(orderId)}`);
    // status -1 = "No payments found": a valid empty result, not an error.
    if (json.status === -1) return { status: -1, msg: json.msg, data: [] };
    return this.unwrap(json);
  }

  async listSubscriptions() {
    return this.unwrap(await this.request("GET", "/subscription"));
  }

  async getSubscriptionPayments(subscriptionId: number) {
    return this.unwrap(await this.request("GET", `/subscription/${subscriptionId}/payments`));
  }

  async retrySubscription(subscriptionId: number) {
    return this.unwrap(await this.request("POST", "/subscription/retry", { subscription_id: subscriptionId }));
  }

  async cancelSubscription(subscriptionId: number) {
    return this.unwrap(await this.request("POST", "/subscription/cancel", { subscription_id: subscriptionId }));
  }

  async refundPayment(paymentId: string, description: string, amount?: number) {
    const body: Record<string, unknown> = { payment_id: paymentId, description };
    if (amount !== undefined) body.amount = amount;
    return this.unwrap(await this.request("POST", "/payment/refund", body));
  }

  audit(action: string, detail: Record<string, unknown>, outcome: string) {
    if (!this.cfg.auditLog) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), env: this.cfg.env, action, detail, outcome });
    try {
      appendFileSync(this.cfg.auditLog, line + "\n");
    } catch {
      // Audit failure must not crash the server; stderr is safe for stdio.
      console.error("audit log write failed");
    }
  }
}
