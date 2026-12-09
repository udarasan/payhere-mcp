# PayHere MCP Server

Let AI assistants like Claude look up PayHere payments and subscriptions in plain language, for example: *"Show me the payment for order ORD-1021"* or *"Which subscriptions have failed?"*

> **Unofficial community project.** This is not affiliated with, endorsed by, or supported by PayHere. "PayHere" is a trademark of its owner. Use the official [PayHere documentation](https://support.payhere.lk/) as the source of truth.

---

## Why this exists

I built this to **help developers and small businesses in Sri Lanka** work faster with the PayHere APIs and with AI tools. It is a free, open-source helper.

It is **not** meant to harm, compete with, or undermine PayHere's business model:

- It only uses PayHere's **official, public Merchant APIs**, with the merchant's own API credentials.
- It does **not** bypass authentication, scrape data, or work around any limits. It respects PayHere's rate limit and the live-environment domain and IP whitelisting.
- It does **not** replace the PayHere checkout or take customers away from it. Payments still flow through PayHere.
- Every merchant can only see and do what their own API key allows.

If you represent PayHere and have any concern about this project, please open an issue and I will respond promptly.

---

## What is MCP?

The **Model Context Protocol (MCP)** is an open standard that lets AI apps (Claude, Cursor, and others) safely use external tools. This project is an MCP *server*: it gives your AI assistant a small set of PayHere tools.

```
You  →  AI assistant (Claude)  →  PayHere MCP Server  →  PayHere Merchant API
```

---

## What it can do

| Tool | What it does | Type |
|---|---|---|
| `search_payments_by_order_id` | Find payments for an order ID | Read-only |
| `list_subscriptions` | List subscriptions, optionally by status (ACTIVE, COMPLETED, FAILED) | Read-only |
| `get_subscription_payments` | Show the payments of one subscription | Read-only |
| `retry_subscription` | Retry charging a failed subscription | **Write** |
| `cancel_subscription` | Cancel a subscription | **Write** |
| `refund_payment` | Refund a payment, in full or in part | **Write (moves money)** |

**Limitation:** PayHere's Retrieval API has no "list all payments" endpoint, so payments can only be looked up by `order_id`.

---

## Quick start (about 5 minutes)

### 1. Get PayHere API credentials
1. Log in to your PayHere account (use the **Sandbox** first).
2. Go to **Settings → API Keys** and create an app.
3. Add your domain to the whitelist and tick the permissions you need.
4. Copy the **App ID** and **App Secret**.

### 2. Install
Requires Node.js 20 or newer.

```bash
git clone https://github.com/udarasan/payhere-mcp.git
cd payhere-mcp
npm install
npm run build
```

### 3. Connect to your AI app

**Claude Code**
```bash
claude mcp add payhere \
  -e PAYHERE_APP_ID=your_app_id \
  -e PAYHERE_APP_SECRET=your_app_secret \
  -e PAYHERE_ENV=sandbox \
  -- node /full/path/to/payhere-mcp/dist/server.js
```

**Claude Desktop** — edit `claude_desktop_config.json`:
```json
{
  "mcpServers": {
    "payhere": {
      "command": "node",
      "args": ["/full/path/to/payhere-mcp/dist/server.js"],
      "env": {
        "PAYHERE_APP_ID": "your_app_id",
        "PAYHERE_APP_SECRET": "your_app_secret",
        "PAYHERE_ENV": "sandbox"
      }
    }
  }
}
```

Restart the app, then try: *"List my failed PayHere subscriptions."*

### 4. Test it without the AI app (optional)
```bash
npx @modelcontextprotocol/inspector node dist/server.js
```

---

## Configuration

| Variable | Default | Description |
|---|---|---|
| `PAYHERE_APP_ID` | required | Your PayHere app ID |
| `PAYHERE_APP_SECRET` | required | Your PayHere app secret |
| `PAYHERE_ENV` | `sandbox` | `sandbox` or `live` |
| `PAYHERE_ENABLE_WRITES` | `false` | Set to `true` to allow retry, cancel and refund |
| `PAYHERE_MAX_REFUND` | not set | Maximum refund per call. When set, an amount is required |
| `PAYHERE_AUDIT_LOG` | not set | File path. Every write action is logged as one JSON line |

---

## Safety built in

- **Read-only by default.** Money-moving tools are disabled until you set `PAYHERE_ENABLE_WRITES=true`.
- **Explicit confirmation.** Every write call needs `confirm: true`, so the AI must ask you first.
- **Refund cap** and **audit log** are available for extra control.
- **Secrets stay in environment variables**, never in prompts or tool arguments.
- **Rate limiting.** Requests are kept under PayHere's limit of 20 per 10 seconds.
- **Automatic token refresh** for the OAuth access token.

### Please be careful
- **Start in sandbox.** Switch to `live` only after you are comfortable.
- Responses include customer details (name, email, phone, masked card). Only connect this to AI apps you trust.
- Never commit your `.env` file or share your App Secret.
- You are responsible for the actions taken with your own credentials.

---

## Going live

PayHere's live Merchant APIs only accept requests from **whitelisted domains and approved server IPs**. To use `PAYHERE_ENV=live`, email PayHere support with your server's static IP. A laptop with a changing IP will not work; run the server on a VPS or another host with a fixed IP.

---

## Development

```bash
npm run dev     # run from source
npm test        # build + end-to-end tests against a mock PayHere server
```

The tests cover read tools, empty results, token refresh, the write guard, the refund cap, error handling and the audit log. They run against a mock server, not the real PayHere sandbox, so please report anything that differs in practice.

### Project layout
```
src/payhere.ts   PayHere API client (OAuth, rate limit, audit log)
src/server.ts    MCP tool definitions and safety checks
test/e2e.ts      End-to-end tests with a mock PayHere server
```

---

## Roadmap
- Remote deployment (Streamable HTTP with OAuth)
- Verification against more sandbox scenarios
- Optional masking of customer personal data

Contributions are welcome. Please open an issue first for larger changes.

---

## Disclaimer

This software is provided "as is", without warranty of any kind. It is an independent project and is not an official PayHere product. The author is not responsible for financial loss, data exposure or other damage resulting from its use. Always test in the sandbox and review what an AI assistant is about to do before confirming any write action.

## License

[MIT](LICENSE) © Udara San
