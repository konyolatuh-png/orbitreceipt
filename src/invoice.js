import { createHash, randomUUID } from "node:crypto";

export const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
export const PUBLIC_PASSPHRASE = "Public Global Stellar Network ; September 2015";
const ADDRESS_RE = /^G[A-Z2-7]{55}$/;
const STROOPS_PER_XLM = 10_000_000n;

export function assertStellarAddress(address, field = "destination") {
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) {
    throw new TypeError(`${field} must be a Stellar account id (G..., 56 chars)`);
  }
  return address;
}

/** Parse an XLM amount string into stroops (BigInt). Max 7 decimals. */
export function parseAmountToStroops(amount) {
  if (typeof amount !== "string" || !/^\d+(\.\d{1,7})?$/.test(amount.trim())) {
    throw new TypeError("amount must be a positive decimal string with at most 7 decimals");
  }
  const [whole, frac = ""] = amount.trim().split(".");
  const stroops = BigInt(whole) * STROOPS_PER_XLM + BigInt(frac.padEnd(7, "0") || "0");
  if (stroops <= 0n) throw new TypeError("amount must be greater than zero");
  return stroops;
}

export function stroopsToAmount(stroops) {
  const value = BigInt(stroops);
  const whole = value / STROOPS_PER_XLM;
  const frac = (value % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

/**
 * Create an invoice whose SHA-256 commitment is carried on-chain as a
 * MEMO_HASH. The payer cannot alter amount/destination/description without
 * changing the memo, and the merchant/agent can verify payment from Horizon
 * alone — no database or trusted webhook required.
 */
const ASSET_CODE_RE = /^[A-Za-z0-9]{1,12}$/;

/** Normalize asset input: "XLM"/undefined = native; {code, issuer} = issued asset (e.g. USDC). */
export function normalizeAsset(asset) {
  if (asset === undefined || asset === null || asset === "XLM") {
    return { asset: "XLM", assetCode: "XLM", assetIssuer: null };
  }
  const code = typeof asset === "string" ? asset.split(":")[0] : asset.code;
  const issuer = typeof asset === "string" ? asset.split(":")[1] : asset.issuer;
  if (typeof code !== "string" || !ASSET_CODE_RE.test(code) || code === "XLM") {
    throw new TypeError("asset code must be 1-12 alphanumeric characters (use XLM for native)");
  }
  assertStellarAddress(issuer, "asset issuer");
  return { asset: `${code}:${issuer}`, assetCode: code, assetIssuer: issuer };
}

export function createInvoice({
  destination,
  amount,
  description = "",
  invoiceId = randomUUID(),
  expiresAt = null,
  network = "testnet",
  asset,
} = {}) {
  assertStellarAddress(destination);
  if (!["testnet", "public"].includes(network)) throw new TypeError("network must be testnet or public");
  if (typeof description !== "string" || description.length > 280) {
    throw new TypeError("description must be a string of at most 280 characters");
  }
  if (expiresAt !== null && Number.isNaN(Date.parse(expiresAt))) {
    throw new TypeError("expiresAt must be an ISO date-time or null");
  }
  const amountStroops = parseAmountToStroops(String(amount));
  const normalizedAsset = normalizeAsset(asset);
  const core = {
    version: 1,
    invoiceId: String(invoiceId),
    destination,
    amount: stroopsToAmount(amountStroops),
    amountStroops: amountStroops.toString(),
    asset: normalizedAsset.asset,
    ...(normalizedAsset.assetIssuer
      ? { assetCode: normalizedAsset.assetCode, assetIssuer: normalizedAsset.assetIssuer }
      : {}),
    description,
    expiresAt,
    network,
  };
  const commitment = createHash("sha256").update(stableStringify(core)).digest();
  return {
    ...core,
    memoType: "MEMO_HASH",
    memoHashHex: commitment.toString("hex"),
    memoHashBase64: commitment.toString("base64"),
    payUri: buildSep7PayUri(core, commitment),
  };
}

export function buildSep7PayUri(invoice, commitmentBytes) {
  const memo = commitmentBytes
    ? Buffer.from(commitmentBytes).toString("base64")
    : invoice.memoHashBase64;
  const params = new URLSearchParams({
    destination: invoice.destination,
    amount: invoice.amount,
    memo,
    memo_type: "MEMO_HASH",
    msg: `OrbitReceipt invoice ${invoice.invoiceId}`.slice(0, 300),
    network_passphrase: invoice.network === "public" ? PUBLIC_PASSPHRASE : TESTNET_PASSPHRASE,
  });
  if (invoice.assetIssuer) {
    params.set("asset_code", invoice.assetCode);
    params.set("asset_issuer", invoice.assetIssuer);
  }
  return `web+stellar:pay?${params.toString()}`;
}

/** Recompute the commitment; detects any tampering with invoice fields. */
export function verifyInvoiceIntegrity(invoice) {
  const { memoType, memoHashHex, memoHashBase64, payUri, ...core } = invoice;
  const expected = createHash("sha256").update(stableStringify(core)).digest();
  return expected.toString("hex") === memoHashHex && expected.toString("base64") === memoHashBase64;
}

const PAYMENT_OP_TYPES = new Set([
  "payment",
  // Path payments let the payer spend a different asset while the merchant
  // still receives exactly the invoice asset: Horizon reports the
  // destination asset/amount on the operation, which is what we match.
  "path_payment_strict_receive",
  "path_payment_strict_send",
]);

export function isPathPaymentOp(op) {
  return op?.type === "path_payment_strict_receive" || op?.type === "path_payment_strict_send";
}

function matchingPaymentOps(invoice, operations) {
  return (operations ?? []).filter((op) => {
    if (!PAYMENT_OP_TYPES.has(op.type) || op.to !== invoice.destination) return false;
    if (!invoice.assetIssuer) return op.asset_type === "native";
    return (
      (op.asset_type === "credit_alphanum4" || op.asset_type === "credit_alphanum12") &&
      op.asset_code === invoice.assetCode &&
      op.asset_issuer === invoice.assetIssuer
    );
  });
}

/**
 * Classify how much of the invoice total has actually arrived, independent of
 * the strict `status` (which stays "paid" only for an exact, in-time,
 * memo-matching settlement so the replay registry can never consume an
 * overpayment as if it were exact). `refundDueAmount` is the excess a
 * merchant/agent should return to the payer on an overpayment.
 */
export function settlementFields(paidStroops, expectedStroops) {
  const paid = BigInt(paidStroops);
  const expected = BigInt(expectedStroops);
  const overpaidStroops = paid > expected ? paid - expected : 0n;
  const remainingStroops = expected > paid ? expected - paid : 0n;
  return {
    settlement:
      paid === 0n ? "none" : paid < expected ? "partial" : paid === expected ? "exact" : "overpaid",
    remainingAmount: stroopsToAmount(remainingStroops),
    overpaidAmount: stroopsToAmount(overpaidStroops),
    refundDueAmount: stroopsToAmount(overpaidStroops),
  };
}

/**
 * Pure verification of a Horizon transaction + its operations against an
 * invoice. Returns a receipt object; never trusts a client-supplied status.
 */
export function verifyPayment(invoice, transaction, operations) {
  const checks = {
    invoiceIntegrity: verifyInvoiceIntegrity(invoice),
    transactionSuccessful: transaction?.successful === true,
    memoMatches:
      transaction?.memo_type === "hash" && transaction?.memo === invoice.memoHashBase64,
  };
  const payments = matchingPaymentOps(invoice, operations);
  const paidStroops = payments.reduce(
    (sum, op) => sum + parseAmountToStroops(String(op.amount)),
    0n,
  );
  const expectedStroops = BigInt(invoice.amountStroops);
  checks.destinationPaid = payments.length > 0;
  checks.amountExact = paidStroops === expectedStroops;
  const paidAt = transaction?.created_at ?? null;
  checks.notExpired =
    !invoice.expiresAt || (paidAt !== null && Date.parse(paidAt) <= Date.parse(invoice.expiresAt));

  const paid = Object.values(checks).every(Boolean);
  return {
    status: paid ? "paid" : "unpaid",
    invoiceId: invoice.invoiceId,
    destination: invoice.destination,
    expectedAmount: invoice.amount,
    paidAmount: stroopsToAmount(paidStroops),
    ...settlementFields(paidStroops, expectedStroops),
    differenceStroops: (paidStroops - expectedStroops).toString(),
    asset: invoice.asset ?? "XLM",
    network: invoice.network,
    txHash: transaction?.hash ?? null,
    ledger: transaction?.ledger ?? null,
    paidAt,
    payer: payments[0]?.from ?? transaction?.source_account ?? null,
    viaPathPayment: payments.some(isPathPaymentOp),
    checks,
  };
}

/**
 * Aggregate verification for split/installment payments: several successful
 * transactions carrying the same MEMO_HASH commitment are summed until they
 * reach the exact invoice amount. Duplicate tx hashes count once, payments
 * after expiry are reported as `lateAmount` but never counted toward the
 * total, and wrong-memo/failed transactions are ignored. Entries are
 * `{ transaction, operations }` pairs as returned by Horizon.
 */
export function verifyPayments(invoice, entries) {
  const seen = new Set();
  const counted = [];
  let paidStroops = 0n;
  let lateStroops = 0n;
  for (const { transaction, operations } of entries ?? []) {
    if (!transaction?.hash || seen.has(transaction.hash)) continue;
    seen.add(transaction.hash);
    if (transaction.successful !== true) continue;
    if (transaction.memo_type !== "hash" || transaction.memo !== invoice.memoHashBase64) continue;
    const ops = matchingPaymentOps(invoice, operations);
    if (ops.length === 0) continue;
    const amountStroops = ops.reduce(
      (sum, op) => sum + parseAmountToStroops(String(op.amount)),
      0n,
    );
    const paidAt = transaction.created_at ?? null;
    const late =
      invoice.expiresAt && (paidAt === null || Date.parse(paidAt) > Date.parse(invoice.expiresAt));
    if (late) {
      lateStroops += amountStroops;
      continue;
    }
    paidStroops += amountStroops;
    counted.push({
      txHash: transaction.hash,
      amount: stroopsToAmount(amountStroops),
      paidAt,
      payer: ops[0]?.from ?? transaction.source_account ?? null,
      viaPathPayment: ops.some(isPathPaymentOp),
    });
  }
  const expectedStroops = BigInt(invoice.amountStroops);
  const checks = {
    invoiceIntegrity: verifyInvoiceIntegrity(invoice),
    destinationPaid: counted.length > 0,
    amountExact: paidStroops === expectedStroops,
    notExpired: counted.length > 0 || lateStroops === 0n,
  };
  const paid = Object.values(checks).every(Boolean);
  return {
    status: paid ? "paid" : "unpaid",
    invoiceId: invoice.invoiceId,
    destination: invoice.destination,
    expectedAmount: invoice.amount,
    paidAmount: stroopsToAmount(paidStroops),
    ...settlementFields(paidStroops, expectedStroops),
    lateAmount: stroopsToAmount(lateStroops),
    differenceStroops: (paidStroops - expectedStroops).toString(),
    asset: invoice.asset ?? "XLM",
    network: invoice.network,
    txHash: counted[counted.length - 1]?.txHash ?? null,
    txHashes: counted.map((p) => p.txHash),
    payments: counted,
    viaPathPayment: counted.some((p) => p.viaPathPayment),
    paidAt: counted[counted.length - 1]?.paidAt ?? null,
    checks,
  };
}
