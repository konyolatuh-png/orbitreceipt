import { verifyPayment, verifyPayments } from "./invoice.js";

export const HORIZON_URLS = {
  testnet: "https://horizon-testnet.stellar.org",
  public: "https://horizon.stellar.org",
};

async function getJson(url, fetchImpl) {
  const response = await fetchImpl(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new Error(`Horizon request failed (${response.status}) for ${url}`);
  }
  return response.json();
}

/** Fetch a transaction and its operations from Horizon, then verify. */
export async function verifyPaymentByTxHash(invoice, txHash, { fetchImpl = fetch } = {}) {
  if (!/^[0-9a-fA-F]{64}$/.test(txHash ?? "")) throw new TypeError("txHash must be 64 hex chars");
  const base = HORIZON_URLS[invoice.network] ?? HORIZON_URLS.testnet;
  const transaction = await getJson(`${base}/transactions/${txHash}`, fetchImpl);
  const opsPage = await getJson(`${base}/transactions/${txHash}/operations?limit=200`, fetchImpl);
  const operations = opsPage?._embedded?.records ?? [];
  return verifyPayment(invoice, transaction, operations);
}

/**
 * Find the payment for an invoice without the payer supplying a tx hash:
 * scan the destination account's recent transactions on Horizon for
 * successful ones carrying this invoice's MEMO_HASH commitment, then verify
 * them in aggregate (split/installment payments sum to the invoice total).
 * Returns the receipt plus `found` and `scannedTransactions`; when nothing
 * matches (or the account does not exist yet) the receipt is `unpaid` with
 * `found: false`. Scanning is bounded (maxPages x 200 transactions, newest
 * first); all bounded pages are scanned so older installments are not missed.
 */
export async function findPayment(invoice, { fetchImpl = fetch, maxPages = 5 } = {}) {
  const base = HORIZON_URLS[invoice.network] ?? HORIZON_URLS.testnet;
  let url = `${base}/accounts/${invoice.destination}/transactions?order=desc&limit=200`;
  let scannedTransactions = 0;
  const matches = [];
  for (let page = 0; page < maxPages && url; page += 1) {
    const response = await fetchImpl(url, { headers: { accept: "application/json" } });
    if (response.status === 404) break; // account not created yet: no payment possible
    if (!response.ok) throw new Error(`Horizon request failed (${response.status}) for ${url}`);
    const body = await response.json();
    const records = body?._embedded?.records ?? [];
    scannedTransactions += records.length;
    for (const tx of records) {
      if (
        tx.successful === true &&
        tx.memo_type === "hash" &&
        tx.memo === invoice.memoHashBase64
      ) {
        matches.push(tx);
      }
    }
    url = records.length > 0 ? (body?._links?.next?.href ?? null) : null;
  }
  if (matches.length > 0) {
    const entries = [];
    for (const tx of matches) {
      const opsPage = await getJson(`${base}/transactions/${tx.hash}/operations?limit=200`, fetchImpl);
      entries.push({ transaction: tx, operations: opsPage?._embedded?.records ?? [] });
    }
    const receipt = verifyPayments(invoice, entries);
    return { ...receipt, found: true, scannedTransactions };
  }
  return {
    status: "unpaid",
    found: false,
    scannedTransactions,
    invoiceId: invoice.invoiceId,
    destination: invoice.destination,
    expectedAmount: invoice.amount,
    paidAmount: "0",
    settlement: "none",
    remainingAmount: invoice.amount,
    overpaidAmount: "0",
    refundDueAmount: "0",
    asset: invoice.asset ?? "XLM",
    network: invoice.network,
    txHash: null,
  };
}
