#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createInvoice } from "./invoice.js";
import { findPayment, verifyPaymentByTxHash } from "./horizon.js";
import { ReplayRegistry } from "./registry.js";

const [command, ...args] = process.argv.slice(2);

function flag(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}

try {
  if (command === "create") {
    const invoice = createInvoice({
      destination: flag("destination"),
      amount: flag("amount"),
      description: flag("description") ?? "",
      invoiceId: flag("id"),
      expiresAt: flag("expires-at") ?? null,
      network: flag("network") ?? "testnet",
      asset: flag("asset-code")
        ? { code: flag("asset-code"), issuer: flag("asset-issuer") }
        : undefined,
    });
    console.log(JSON.stringify(invoice, null, 2));
  } else if (command === "verify" || command === "find") {
    const invoice = JSON.parse(await readFile(flag("invoice"), "utf8"));
    // verify: payer supplied the tx hash. find: scan the destination
    // account on Horizon for this invoice's MEMO_HASH, no hash needed.
    const receipt =
      command === "find"
        ? await findPayment(invoice)
        : await verifyPaymentByTxHash(invoice, flag("tx"));
    // Optional replay protection: --registry <path> claims a paid tx once;
    // a second claim of the same tx is reported as a replay (exit 3).
    if (flag("registry")) {
      receipt.registry = new ReplayRegistry(flag("registry")).claim(receipt);
    }
    console.log(JSON.stringify(receipt, null, 2));
    process.exitCode =
      receipt.registry?.reason === "replay" ? 3 : receipt.status === "paid" ? 0 : 2;
  } else {
    console.error(`Usage:
  node src/cli.js create --destination G... --amount 1.5 --description "Invoice #42" [--asset-code USDC --asset-issuer G...]
  node src/cli.js verify --invoice invoice.json --tx <64-hex-tx-hash> [--registry consumed.json]
  node src/cli.js find --invoice invoice.json [--registry consumed.json]`);
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
}
