/**
 * End-to-end testnet demo. Creates two throwaway keypairs in memory, funds
 * them with Friendbot, pays an OrbitReceipt invoice with its MEMO_HASH
 * commitment, then verifies the payment from Horizon and writes public
 * evidence (no secrets) to demo-evidence.json.
 */
import { writeFile } from "node:fs/promises";
import * as StellarSdk from "@stellar/stellar-sdk";
import { createInvoice } from "../src/invoice.js";
import { verifyPaymentByTxHash } from "../src/horizon.js";

const HorizonServer = StellarSdk.Horizon?.Server ?? StellarSdk.Server;
const horizon = new HorizonServer("https://horizon-testnet.stellar.org");

async function fund(publicKey) {
  const response = await fetch(`https://friendbot.stellar.org?addr=${publicKey}`);
  if (!response.ok) throw new Error(`Friendbot failed (${response.status}) for ${publicKey}`);
}

const payer = StellarSdk.Keypair.random();
const merchant = StellarSdk.Keypair.random();
console.log("Funding throwaway testnet accounts via Friendbot…");
await fund(payer.publicKey());
await fund(merchant.publicKey());

const invoice = createInvoice({
  destination: merchant.publicKey(),
  amount: "1.5",
  description: "OrbitReceipt hackathon demo invoice",
  invoiceId: `demo-${Date.now()}`,
  network: "testnet",
});
console.log("Invoice pay URI:", invoice.payUri);

const account = await horizon.loadAccount(payer.publicKey());
const tx = new StellarSdk.TransactionBuilder(account, {
  fee: StellarSdk.BASE_FEE,
  networkPassphrase: StellarSdk.Networks.TESTNET,
})
  .addOperation(
    StellarSdk.Operation.payment({
      destination: invoice.destination,
      asset: StellarSdk.Asset.native(),
      amount: invoice.amount,
    }),
  )
  .addMemo(StellarSdk.Memo.hash(Buffer.from(invoice.memoHashHex, "hex")))
  .setTimeout(120)
  .build();
tx.sign(payer);
const submitted = await horizon.submitTransaction(tx);
console.log("Submitted tx:", submitted.hash);

// Horizon ingestion can lag a moment; retry verification briefly.
let receipt;
for (let attempt = 0; attempt < 10; attempt += 1) {
  try {
    receipt = await verifyPaymentByTxHash(invoice, submitted.hash);
    if (receipt.status === "paid") break;
  } catch {
    // not ingested yet
  }
  await new Promise((resolve) => setTimeout(resolve, 2000));
}

const evidence = {
  network: "testnet",
  payer: payer.publicKey(),
  merchant: merchant.publicKey(),
  invoice,
  txHash: submitted.hash,
  explorer: `https://stellar.expert/explorer/testnet/tx/${submitted.hash}`,
  receipt,
  generatedAt: new Date().toISOString(),
};
await writeFile(new URL("../demo-evidence.json", import.meta.url), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(receipt, null, 2));
if (receipt?.status !== "paid") process.exitCode = 2;
