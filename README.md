# 🛰️ OrbitReceipt

**Verifiable Stellar payment requests and receipts for freelancers, small
sellers, and AI agents — no custody, no database, no private keys.**

Built for **Stellar Hacks: Full Orbit** (deadline 29 Dec 2026).

## The problem

A freelancer or an AI agent asks to be paid in XLM or an issued asset such as USDC. The payer says "sent".
How does the payee *prove* the right amount reached the right account for the
right invoice — without trusting a screenshot, a webhook, or a custodial
payment processor? A plain payment to an address proves almost nothing: the
amount, the purpose, and the invoice it belongs to are all ambiguous.

## How OrbitReceipt works

1. **Create an invoice.** OrbitReceipt hashes the invoice core (destination,
   exact amount in stroops, description, invoice id, expiry, network) with
   SHA-256. That commitment becomes the transaction's `MEMO_HASH`, so the
   payer cannot change any field without changing the memo.
2. **Share a SEP-7 pay URI.** The invoice includes a standard
   `web+stellar:pay?...&memo_type=MEMO_HASH` link any Stellar wallet can open.
3. **Verify from Horizon alone.** Given the invoice and a transaction hash,
   OrbitReceipt fetches the transaction and its operations from Horizon and
   checks: invoice integrity, transaction success, memo commitment match,
   destination paid, exact amount (stroop-level, under/overpayment reported),
   and expiry. The result is a machine-readable **receipt** an agent or
   merchant backend can act on.

Because verification is pure and stateless, an AI agent can issue invoices and
confirm payment autonomously, while funds go straight to the merchant's own
account. OrbitReceipt never holds keys or funds.

## Verified on Stellar testnet

A real end-to-end run (throwaway Friendbot accounts, secrets never stored):

- **Tx hash:** `99899da6714365c0f4ba8fb39042c7badbec78b4ae2e2e927332dd6ea176f855`
- **Explorer:** https://stellar.expert/explorer/testnet/tx/99899da6714365c0f4ba8fb39042c7badbec78b4ae2e2e927332dd6ea176f855
- **Result:** 1.5 XLM invoice verified `paid`, all six checks green.
- Full public evidence: [`demo-evidence.json`](./demo-evidence.json)

## How to run

Requires Node.js ≥ 20.

```bash
npm install
npm test            # 13 unit tests: amounts, commitment, paid/underpaid/expired, issued assets, replay registry, payment auto-find, split payments, path payments, overpayment/refund-due
npm run demo:testnet  # full testnet payment + verification, writes demo-evidence.json
npm start           # web UI + API on http://localhost:8787
```

That is the whole setup. No environment variables or secrets are needed;
`PORT` is the only optional variable.

### CLI

```bash
node src/cli.js create --destination G... --amount 1.5 --description "Logo design"
node src/cli.js create --destination G... --amount 25 --asset-code USDC --asset-issuer G...
node src/cli.js verify --invoice invoice.json --tx <64-hex-tx-hash>
# add --registry consumed.json for replay protection (exit 3 on replay)
node src/cli.js verify --invoice invoice.json --tx <64-hex-tx-hash> --registry consumed.json
# No tx hash from the payer? find scans the destination account on Horizon
# for this invoice's MEMO_HASH and verifies in aggregate — split/installment
# payments with the same memo sum to the total, duplicates count once,
# late installments are reported but never counted (exit 0 paid / 2 unpaid):
node src/cli.js find --invoice invoice.json [--registry consumed.json]
```

### API (agent-ready JSON)

```bash
curl -X POST localhost:8787/invoices -H 'content-type: application/json' \
  -d '{"destination":"G...","amount":"1.5","description":"Logo design"}'

curl -X POST localhost:8787/verify -H 'content-type: application/json' \
  -d '{"invoice": { ...invoice object... }, "txHash": "..."}'
# 200 + receipt when paid, 402 + receipt with failing checks when not
# With ORBITRECEIPT_REGISTRY=/path/consumed.json set on the server, a paid tx
# settles an invoice only once; replaying it returns 409 + the first claim.

curl -X POST localhost:8787/find -H 'content-type: application/json' \
  -d '{"invoice": { ...invoice object... }}'
# Like /verify but no txHash needed: scans the destination account's recent
# Horizon transactions (bounded, newest first) for the invoice MEMO_HASH.
```

## Project layout

| File | What it does |
| --- | --- |
| `src/invoice.js` | Core: amount parsing (BigInt stroops), invoice commitment, SEP-7 URI, pure payment verification |
| `src/horizon.js` | Horizon fetch, verification by tx hash, and payment auto-find by memo scan |
| `src/registry.js` | Optional file-backed replay registry: a paid tx settles an invoice once |
| `src/server.js` | Zero-dependency HTTP API + web UI |
| `src/cli.js` | Command-line create/verify/find |
| `scripts/demo-testnet.js` | Ephemeral-account testnet demo that produces the evidence above |
| `test/invoice.test.js` | Node test suite (no network needed) |

## Honest status / limitations

- **Native XLM and issued assets** (e.g. USDC) are supported: the commitment
  binds asset code + issuer, the SEP-7 URI carries `asset_code`/`asset_issuer`,
  and verification rejects native or lookalike-issuer payments for an
  issued-asset invoice. On-chain evidence above is XLM; issued-asset flow is
  unit-tested, not yet demoed on testnet.
- **Path payments settle invoices too.** If the payer spends a different
  asset via `path_payment_strict_receive`/`path_payment_strict_send`, the
  merchant still receives exactly the invoice asset; Horizon reports the
  destination asset/amount on the operation, and that is what verification
  matches (receipt flags `viaPathPayment`). Unit-tested; the on-chain demo
  above is a plain XLM payment.
- **Overpayment is explicit, never silently "paid".** Receipts carry a
  `settlement` classification (`none` / `partial` / `exact` / `overpaid`)
  plus `remainingAmount`, `overpaidAmount` and `refundDueAmount`, so a
  merchant/agent knows exactly what excess to return to the payer. The strict
  `status` stays `paid` only for an exact settlement, so the replay registry
  can never consume an overpayment as if it were exact.
- **Replay protection is opt-in.** Verification itself is stateless; enable
  the file-backed registry (`--registry` on the CLI, `ORBITRECEIPT_REGISTRY`
  on the server) so one payment cannot settle the same invoice twice. It is
  single-process JSON, not a distributed store.
- **SEP-7 URI is unsigned** (no `origin_domain` signature yet).
- **Testnet-verified, mainnet-ready code path** (`network: "public"` switches
  Horizon and passphrase), but no mainnet transaction has been made.

## Who it is for

Freelancers and small online sellers in crypto-friendly markets who want
payment proof without a processor, and AI agents that need to charge for work
and confirm payment programmatically — the agent-payments track of Full Orbit,
with receipts instead of trust.

## License

MIT
