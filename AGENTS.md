# AGENTS.md

OrbitReceipt: verifiable Stellar invoices/receipts. Node ≥ 20, ESM.

- Install: `npm install`
- Test (offline): `npm test`
- Demo (Stellar testnet, Friendbot, throwaway keys in memory only): `npm run demo:testnet`
- Run UI/API: `npm start` → http://localhost:8787 (`PORT` optional)
- No secrets or env vars required. Never commit a Stellar secret key.
- Core logic is `src/invoice.js` (pure, no I/O); Horizon access is `src/horizon.js`.
