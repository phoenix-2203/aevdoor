import { createServer } from "node:http";
import { isAddress } from "viem";
import { explain, intentFromParam, normalizeIntent, readStatus } from "aevdoor";

const MAX_BODY = 16 * 1024;
const json = (res, status, body) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
  });
  res.end(JSON.stringify(body, (_, v) => (typeof v === "bigint" ? v.toString() : v)));
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * HTTP API for the web app and agents:
 *   GET  /health                 keeper and chain state
 *   POST /intents                { "intent": "<link param>" } or { "intent": {...} }: watch it, get its address
 *   GET  /intents/:address       the intent, its live status and every outcome so far
 *   POST /relay                  a signed EIP-3009 transferWithAuthorization to a watched address (gasless pay)
 */
export function createApi(keeper, { chainId }) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "OPTIONS") return json(res, 204, {});

      if (req.method === "GET" && url.pathname === "/health") {
        return json(res, 200, {
          ok: true,
          chainId,
          factory: keeper.factory,
          keeper: keeper.wc?.account?.address ?? null,
          watching: keeper.intents.size,
          nextBlock: keeper.nextBlock,
        });
      }

      if (req.method === "POST" && url.pathname === "/intents") {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error: "send JSON: { \"intent\": ... }" });
        }
        let intent;
        try {
          intent = typeof body.intent === "string" ? intentFromParam(body.intent) : normalizeIntent(body.intent);
        } catch (e) {
          return json(res, 400, { error: `malformed intent: ${e.message}` });
        }
        try {
          const address = keeper.register(intent, "api");
          return json(res, 200, { address, explanation: explain(intent) });
        } catch (e) {
          return json(res, 400, { error: e.message });
        }
      }

      if (req.method === "POST" && url.pathname === "/relay") {
        let body;
        try {
          body = JSON.parse(await readBody(req));
        } catch {
          return json(res, 400, { error: "send JSON" });
        }
        try {
          const hash = await keeper.relay(body);
          return json(res, 200, { hash });
        } catch (e) {
          return json(res, 400, { error: e.shortMessage ?? e.message });
        }
      }

      const m = url.pathname.match(/^\/intents\/(0x[0-9a-fA-F]{40})$/);
      if (req.method === "GET" && m) {
        if (!isAddress(m[1], { strict: false })) return json(res, 400, { error: "bad address" });
        const view = keeper.view(m[1]);
        if (!view) return json(res, 404, { error: "not watching that address; POST the intent first" });
        const status = await readStatus(keeper.pc, keeper.factory, keeper.get(m[1]).intent);
        return json(res, 200, { ...view, status, explanation: explain(view.intent) });
      }

      return json(res, 404, { error: "not found" });
    } catch (e) {
      return json(res, 500, { error: e.shortMessage ?? e.message });
    }
  });
}
