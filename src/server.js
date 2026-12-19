import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createInvoice } from "./invoice.js";
import { findPayment, verifyPaymentByTxHash } from "./horizon.js";
import { ReplayRegistry } from "./registry.js";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 8787);
// Optional replay protection: set ORBITRECEIPT_REGISTRY=/path/consumed.json
// and a paid tx can settle an invoice only once (replays get HTTP 409).
const registry = process.env.ORBITRECEIPT_REGISTRY
  ? new ReplayRegistry(process.env.ORBITRECEIPT_REGISTRY)
  : null;

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body, null, 2));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64_000) throw new TypeError("request body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(res, 200, { ok: true, service: "orbit-receipt" });
    }
    if (req.method === "GET" && url.pathname === "/") {
      const html = await readFile(join(here, "..", "public", "index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(html);
    }
    // Agent/merchant API: create a payment request. No keys, no custody.
    if (req.method === "POST" && url.pathname === "/invoices") {
      const invoice = createInvoice(await readJson(req));
      return sendJson(res, 201, invoice);
    }
    // Verify a claimed payment against Horizon; returns a receipt.
    // /find does the same without a tx hash: it scans the destination
    // account for this invoice's MEMO_HASH commitment.
    if (req.method === "POST" && (url.pathname === "/verify" || url.pathname === "/find")) {
      const { invoice, txHash } = await readJson(req);
      const receipt =
        url.pathname === "/find"
          ? await findPayment(invoice)
          : await verifyPaymentByTxHash(invoice, txHash);
      if (registry) receipt.registry = registry.claim(receipt);
      if (receipt.registry?.reason === "replay") return sendJson(res, 409, receipt);
      return sendJson(res, receipt.status === "paid" ? 200 : 402, receipt);
    }
    return sendJson(res, 404, { error: "not found" });
  } catch (error) {
    return sendJson(res, 400, { error: String(error.message ?? error) });
  }
});

server.listen(port, () => {
  console.log(`OrbitReceipt listening on http://localhost:${port}`);
});
