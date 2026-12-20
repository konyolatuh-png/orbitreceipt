import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReplayRegistry } from "../src/registry.js";
import { findPayment } from "../src/horizon.js";
import {
  createInvoice,
  parseAmountToStroops,
  stroopsToAmount,
  verifyInvoiceIntegrity,
  verifyPayment,
  verifyPayments,
} from "../src/invoice.js";

const DESTINATION = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7";
const PAYER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

function paidFixture(invoice, overrides = {}) {
  const transaction = {
    hash: "a".repeat(64),
    successful: true,
    memo_type: "hash",
    memo: invoice.memoHashBase64,
    ledger: 12345,
    created_at: "2026-12-19T00:00:00Z",
    source_account: PAYER,
    ...overrides.transaction,
  };
  const operations = overrides.operations ?? [
    {
      type: "payment",
      from: PAYER,
      to: invoice.destination,
      asset_type: "native",
      amount: invoice.amount,
    },
  ];
  return { transaction, operations };
}

test("amount parsing is exact in stroops", () => {
  assert.equal(parseAmountToStroops("1.5"), 15_000_000n);
  assert.equal(parseAmountToStroops("0.0000001"), 1n);
  assert.equal(stroopsToAmount(15_000_000n), "1.5");
  assert.throws(() => parseAmountToStroops("1.00000001"), /at most 7 decimals/);
  assert.throws(() => parseAmountToStroops("0"), /greater than zero/);
  assert.throws(() => parseAmountToStroops("-3"), /decimal string/);
});

test("invoice commitment binds amount, destination and description", () => {
  const invoice = createInvoice({
    destination: DESTINATION,
    amount: "2.25",
    description: "Logo design",
    invoiceId: "inv-42",
  });
  assert.equal(verifyInvoiceIntegrity(invoice), true);
  assert.match(invoice.payUri, /^web\+stellar:pay\?/);
  assert.match(invoice.payUri, /memo_type=MEMO_HASH/);
  const tampered = { ...invoice, amount: "0.01", amountStroops: "100000" };
  assert.equal(verifyInvoiceIntegrity(tampered), false);
});

test("a matching Horizon payment verifies as paid", () => {
  const invoice = createInvoice({ destination: DESTINATION, amount: "2.25", invoiceId: "inv-42" });
  const { transaction, operations } = paidFixture(invoice);
  const receipt = verifyPayment(invoice, transaction, operations);
  assert.equal(receipt.status, "paid");
  assert.equal(receipt.paidAmount, "2.25");
  assert.equal(receipt.payer, PAYER);
});

test("underpayment, wrong memo and expiry are rejected", () => {
  const invoice = createInvoice({
    destination: DESTINATION,
    amount: "2.25",
    invoiceId: "inv-42",
    expiresAt: "2026-12-18T00:00:00Z",
  });
  const underpaid = paidFixture(invoice, {
    operations: [
      { type: "payment", from: PAYER, to: DESTINATION, asset_type: "native", amount: "2.00" },
    ],
  });
  const receipt = verifyPayment(invoice, underpaid.transaction, underpaid.operations);
  assert.equal(receipt.status, "unpaid");
  assert.equal(receipt.checks.amountExact, false);
  assert.equal(receipt.checks.notExpired, false);
  assert.equal(receipt.differenceStroops, "-2500000");

  const wrongMemo = paidFixture(invoice, { transaction: { memo: Buffer.alloc(32).toString("base64") } });
  assert.equal(verifyPayment(invoice, wrongMemo.transaction, wrongMemo.operations).checks.memoMatches, false);
});

test("issued-asset (USDC) invoice binds code+issuer and verifies only matching asset", () => {
  const invoice = createInvoice({
    destination: DESTINATION,
    amount: "25",
    invoiceId: "inv-usdc",
    asset: { code: "USDC", issuer: PAYER },
  });
  assert.equal(invoice.asset, `USDC:${PAYER}`);
  assert.equal(verifyInvoiceIntegrity(invoice), true);
  assert.match(invoice.payUri, /asset_code=USDC/);
  assert.match(invoice.payUri, new RegExp(`asset_issuer=${PAYER}`));
  const good = paidFixture(invoice, {
    operations: [{
      type: "payment", from: PAYER, to: DESTINATION,
      asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: PAYER, amount: "25",
    }],
  });
  assert.equal(verifyPayment(invoice, good.transaction, good.operations).status, "paid");
  // Same amount in native XLM or a lookalike USDC from another issuer must not settle it.
  const native = paidFixture(invoice);
  assert.equal(verifyPayment(invoice, native.transaction, native.operations).status, "unpaid");
  const lookalike = paidFixture(invoice, {
    operations: [{
      type: "payment", from: PAYER, to: DESTINATION,
      asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: DESTINATION, amount: "25",
    }],
  });
  assert.equal(verifyPayment(invoice, lookalike.transaction, lookalike.operations).status, "unpaid");
  assert.throws(
    () => createInvoice({ destination: DESTINATION, amount: "1", asset: { code: "USDC", issuer: "bad" } }),
    /asset issuer/,
  );
});

test("replay registry claims a paid tx once, across restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbitreceipt-"));
  try {
    const path = join(dir, "consumed.json");
    const invoice = createInvoice({ destination: DESTINATION, amount: "2.25", invoiceId: "inv-42" });
    const { transaction, operations } = paidFixture(invoice);
    const receipt = verifyPayment(invoice, transaction, operations);
    assert.equal(receipt.status, "paid");

    const registry = new ReplayRegistry(path);
    assert.deepEqual(registry.claim(receipt), { claimed: true });
    const replay = registry.claim(receipt);
    assert.equal(replay.claimed, false);
    assert.equal(replay.reason, "replay");
    assert.equal(replay.firstClaim.invoiceId, "inv-42");
    // Persisted: a fresh instance (process restart) still rejects the replay.
    assert.equal(new ReplayRegistry(path).has(receipt), true);
    // Same tx hash on the other network is a different payment.
    assert.equal(new ReplayRegistry(path).has({ ...receipt, network: "public" }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("replay registry never records unpaid receipts", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbitreceipt-"));
  try {
    const registry = new ReplayRegistry(join(dir, "consumed.json"));
    const unpaid = { status: "unpaid", txHash: "b".repeat(64), network: "testnet" };
    assert.deepEqual(registry.claim(unpaid), { claimed: false, reason: "unpaid" });
    assert.equal(registry.has(unpaid), false);
    assert.throws(() => registry.has({ txHash: "nope" }), /64-hex/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function horizonMock(invoice, { pages }) {
  const { transaction, operations } = paidFixture(invoice);
  return async (url) => {
    const json = (body, status = 200) => ({
      ok: status < 300,
      status,
      json: async () => body,
    });
    if (url.includes("/operations")) return json({ _embedded: { records: operations } });
    if (url.includes(`/transactions/${transaction.hash}`)) return json(transaction);
    if (url.includes("/accounts/")) {
      const page = pages.shift();
      if (page === 404) return json({}, 404);
      return json(page);
    }
    throw new Error(`unexpected fetch ${url}`);
  };
}

test("findPayment locates the payment by memo, no tx hash needed", async () => {
  const invoice = createInvoice({ destination: DESTINATION, amount: "2.25", invoiceId: "inv-42" });
  const { transaction } = paidFixture(invoice);
  const noise = { hash: "c".repeat(64), successful: true, memo_type: "text", memo: "hi" };
  const failed = { ...transaction, hash: "d".repeat(64), successful: false };
  const fetchImpl = horizonMock(invoice, {
    pages: [
      { _embedded: { records: [noise, failed] }, _links: { next: { href: "https://horizon-testnet.stellar.org/accounts/x/transactions?cursor=2" } } },
      { _embedded: { records: [transaction] }, _links: {} },
    ],
  });
  const receipt = await findPayment(invoice, { fetchImpl });
  assert.equal(receipt.status, "paid");
  assert.equal(receipt.found, true);
  assert.equal(receipt.txHash, transaction.hash);
  assert.equal(receipt.scannedTransactions, 3);
});

test("findPayment reports unpaid when no memo matches or account is new", async () => {
  const invoice = createInvoice({ destination: DESTINATION, amount: "2.25", invoiceId: "inv-42" });
  const noMatch = horizonMock(invoice, {
    pages: [{ _embedded: { records: [{ hash: "e".repeat(64), successful: true, memo_type: "none" }] }, _links: {} }],
  });
  const receipt = await findPayment(invoice, { fetchImpl: noMatch });
  assert.equal(receipt.status, "unpaid");
  assert.equal(receipt.found, false);
  assert.equal(receipt.scannedTransactions, 1);

  const missing = await findPayment(invoice, { fetchImpl: horizonMock(invoice, { pages: [404] }) });
  assert.equal(missing.status, "unpaid");
  assert.equal(missing.found, false);
});

test("invalid destination is rejected", () => {
  assert.throws(() => createInvoice({ destination: "not-an-account", amount: "1" }), /Stellar account id/);
});

test("split payments sum to the invoice total; duplicates and late installments do not count", () => {
  const invoice = createInvoice({
    destination: DESTINATION,
    amount: "3",
    invoiceId: "inv-split",
    expiresAt: "2026-12-25T00:00:00Z",
  });
  const installment = (hash, amount, createdAt) =>
    paidFixture(invoice, {
      transaction: { hash, created_at: createdAt },
      operations: [
        { type: "payment", from: PAYER, to: DESTINATION, asset_type: "native", amount },
      ],
    });
  const first = installment("1".repeat(64), "1.25", "2026-12-20T00:00:00Z");
  const second = installment("2".repeat(64), "1.75", "2026-12-21T00:00:00Z");
  const late = installment("3".repeat(64), "3", "2026-12-26T00:00:00Z");
  const wrongMemo = paidFixture(invoice, {
    transaction: { hash: "4".repeat(64), memo: "AAAA" },
  });

  const partial = verifyPayments(invoice, [first]);
  assert.equal(partial.status, "unpaid");
  assert.equal(partial.paidAmount, "1.25");
  assert.equal(partial.remainingAmount, "1.75");

  const settled = verifyPayments(invoice, [first, second, first, wrongMemo]);
  assert.equal(settled.status, "paid");
  assert.equal(settled.paidAmount, "3");
  assert.equal(settled.remainingAmount, "0");
  assert.deepEqual(settled.txHashes, ["1".repeat(64), "2".repeat(64)]);

  const onlyLate = verifyPayments(invoice, [late]);
  assert.equal(onlyLate.status, "unpaid");
  assert.equal(onlyLate.paidAmount, "0");
  assert.equal(onlyLate.lateAmount, "3");
  assert.equal(onlyLate.checks.notExpired, false);
});

test("path payments settle an invoice in the destination asset", () => {
  // Payer spends XLM, merchant receives exactly 25 USDC via the Stellar DEX:
  // Horizon reports the destination asset/amount on the path-payment op.
  const invoice = createInvoice({
    destination: DESTINATION,
    amount: "25",
    invoiceId: "inv-path",
    asset: { code: "USDC", issuer: PAYER },
  });
  const pathPaid = paidFixture(invoice, {
    operations: [{
      type: "path_payment_strict_receive", from: PAYER, to: DESTINATION,
      asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: PAYER,
      amount: "25", source_asset_type: "native", source_amount: "140.5",
    }],
  });
  const receipt = verifyPayment(invoice, pathPaid.transaction, pathPaid.operations);
  assert.equal(receipt.status, "paid");
  assert.equal(receipt.viaPathPayment, true);

  // A path payment delivering a lookalike asset, or the wrong amount, must not settle it.
  const lookalike = paidFixture(invoice, {
    transaction: { hash: "5".repeat(64) },
    operations: [{
      type: "path_payment_strict_send", from: PAYER, to: DESTINATION,
      asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: DESTINATION,
      amount: "25", source_asset_type: "native", source_amount: "140.5",
    }],
  });
  assert.equal(verifyPayment(invoice, lookalike.transaction, lookalike.operations).status, "unpaid");
  const short = paidFixture(invoice, {
    transaction: { hash: "6".repeat(64) },
    operations: [{
      type: "path_payment_strict_receive", from: PAYER, to: DESTINATION,
      asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: PAYER,
      amount: "24.9999999", source_asset_type: "native", source_amount: "140",
    }],
  });
  const shortReceipt = verifyPayments(invoice, [short]);
  assert.equal(shortReceipt.status, "unpaid");
  assert.equal(shortReceipt.remainingAmount, "0.0000001");
  assert.equal(shortReceipt.viaPathPayment, true);
});

test("overpayment is classified with a refund-due amount, never as exact paid", () => {
  const invoice = createInvoice({ destination: DESTINATION, amount: "3", invoiceId: "inv-over" });
  const over = paidFixture(invoice, {
    operations: [
      { type: "payment", from: PAYER, to: DESTINATION, asset_type: "native", amount: "3.5" },
    ],
  });
  const single = verifyPayment(invoice, over.transaction, over.operations);
  assert.equal(single.status, "unpaid"); // strict: only exact settles / consumes registry
  assert.equal(single.settlement, "overpaid");
  assert.equal(single.paidAmount, "3.5");
  assert.equal(single.remainingAmount, "0");
  assert.equal(single.overpaidAmount, "0.5");
  assert.equal(single.refundDueAmount, "0.5");

  const aggregate = verifyPayments(invoice, [over]);
  assert.equal(aggregate.settlement, "overpaid");
  assert.equal(aggregate.refundDueAmount, "0.5");

  const partial = verifyPayments(invoice, [
    paidFixture(invoice, {
      transaction: { hash: "7".repeat(64) },
      operations: [
        { type: "payment", from: PAYER, to: DESTINATION, asset_type: "native", amount: "1" },
      ],
    }),
  ]);
  assert.equal(partial.settlement, "partial");
  assert.equal(partial.refundDueAmount, "0");
  assert.equal(verifyPayments(invoice, []).settlement, "none");
});
