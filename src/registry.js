import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const TX_HASH_RE = /^[0-9a-f]{64}$/i;

/**
 * Optional replay registry: records which transaction hashes have already
 * settled an invoice, so one payment cannot settle the same invoice twice
 * (or be replayed against a second invoice). Verification itself stays
 * stateless; a merchant/agent that needs replay protection claims the
 * receipt here exactly once. File-backed JSON, written via tmp+rename.
 */
export class ReplayRegistry {
  constructor(path) {
    if (!path) throw new TypeError("registry path is required");
    this.path = path;
    this.entries = {};
    if (existsSync(path)) {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new TypeError(`registry file ${path} is not a JSON object`);
      }
      this.entries = parsed;
    }
  }

  key(receipt) {
    if (!receipt || typeof receipt.txHash !== "string" || !TX_HASH_RE.test(receipt.txHash)) {
      throw new TypeError("receipt.txHash must be a 64-hex transaction hash");
    }
    return `${receipt.network ?? "testnet"}:${receipt.txHash.toLowerCase()}`;
  }

  /** True if this tx has already settled an invoice. */
  has(receipt) {
    return Object.hasOwn(this.entries, this.key(receipt));
  }

  /**
   * Claim a paid receipt. Returns { claimed: true } the first time and
   * { claimed: false, reason: "replay", firstClaim } afterwards.
   * Unpaid receipts are never recorded.
   */
  claim(receipt) {
    if (receipt?.status !== "paid") {
      return { claimed: false, reason: "unpaid" };
    }
    const key = this.key(receipt);
    const firstClaim = this.entries[key];
    if (firstClaim) return { claimed: false, reason: "replay", firstClaim };
    this.entries[key] = {
      invoiceId: receipt.invoiceId,
      destination: receipt.destination,
      amount: receipt.expectedAmount,
      asset: receipt.asset ?? "XLM",
      paidAt: receipt.paidAt ?? null,
      claimedAt: new Date().toISOString(),
    };
    this.persist();
    return { claimed: true };
  }

  persist() {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.entries, null, 2)}\n`);
    renameSync(tmp, this.path);
  }
}
