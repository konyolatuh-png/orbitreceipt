# OrbitReceipt — Stellar Hacks: Full Orbit submission

Built for Stellar Hacks: Full Orbit (deadline 29 Dec 2026, 20:00 UTC).
Open-source; runs on Stellar testnet with verifiable on-chain evidence below.

**Project name:** OrbitReceipt

**Tagline:** Verifiable Stellar payment requests and receipts for freelancers,
small sellers, and AI agents — no custody, no database, no private keys.

**Description:**
OrbitReceipt turns a Stellar payment into a provable invoice settlement. The
invoice core (destination, exact amount in stroops, description, invoice id,
expiry, network) is SHA-256-committed into the transaction's MEMO_HASH, and
the payer gets a standard SEP-7 `web+stellar:pay` URI. Afterwards anyone can
verify from Horizon alone that the exact amount reached the right account for
that invoice, and get a machine-readable receipt. Native XLM and issued assets (e.g. USDC, bound by code+issuer) are supported. Underpayment, wrong memo, lookalike-asset payments,
tampered invoice fields, and expired invoices are all detected, and an
opt-in file-backed replay registry lets a merchant/agent claim each paid tx
exactly once (CLI `--registry`, server `ORBITRECEIPT_REGISTRY`, HTTP 409 on
replay). The merchant/agent does not even need the payer to report a tx
hash: `find` (CLI) / `POST /find` scans the destination account's recent
Horizon transactions for the invoice's MEMO_HASH and verifies the match —
verified live against the testnet evidence tx below. Funds go
straight to the merchant's account; OrbitReceipt never holds keys.

**How to run:** `npm install && npm test && npm run demo:testnet && npm start`
(Node ≥ 20, no secrets/env needed; UI/API at http://localhost:8787.)

**On-chain evidence (testnet):**
- Tx: `99899da6714365c0f4ba8fb39042c7badbec78b4ae2e2e927332dd6ea176f855`
- Explorer: https://stellar.expert/explorer/testnet/tx/99899da6714365c0f4ba8fb39042c7badbec78b4ae2e2e927332dd6ea176f855
- 1.5 XLM invoice verified `paid`, all checks green; see `demo-evidence.json`.

**Honest limitations:** issued-asset flow unit-tested (11/11 tests incl. replay
registry, payment auto-find and split/installment aggregation) but on-chain demo is XLM, unsigned SEP-7 URI, replay registry is
opt-in single-process JSON, mainnet path implemented but only testnet-verified.
