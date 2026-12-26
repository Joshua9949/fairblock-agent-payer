# Confidential Agent Payer

An agent that pays stablecoins confidentially via Fairblock Stabletrust
(`@fairblock/stabletrust` v2.0.17 + ethers v6), self-hosted so keys stay
in-house.

**Testnet only. Mainnet is parked** — Joshua has no funds to host on mainnet
yet, so this build runs on testnet at $0. The code refuses every mainnet
chain ID.

Built by Joshua.

## Privacy model (honest)

- Payment **amounts and confidential balances are encrypted** onchain.
- **Wallet addresses stay visible.** This is confidentiality, not anonymity —
  do not promise privacy the system does not give.
- Deposits and withdrawals cross the public ERC-20 boundary, so those legs
  are visible like ordinary token transfers. The confidential transfer in
  between emits no plain ERC-20 `Transfer` log (verified in the proof below).
- The recipient must have an initialized confidential account before they can
  be paid; `/pay` checks this and returns a clear 422 otherwise.
- Minimum payment **0.01**, at most 2 decimal places.
- Unlike Fairblock's hosted Stabletrust API — which takes a `privateKey`
  field in every request — this service **never accepts, logs, or returns a
  private key over HTTP**. The dedicated agent wallet key lives only in
  server environment variables (`.env`, gitignored, chmod 600). Use a
  dedicated small-float agent wallet, never a main wallet.

## Architecture

```
public/index.html   static UI (health check + pay form)
src/server.js       node:http server, bearer auth, key-over-HTTP refusal
src/service.js      payer logic (Stabletrust client injected for tests)
src/config.js       testnet allowlist + amount validation (mainnet refused)
src/ledger.js       receipt ledger + idempotency store (JSON file, optional)
scripts/prove.mjs   live testnet full-loop proof
test/               node:test unit tests with a mocked SDK client
```

Allowed chains (anything else throws before a client is created):
Base Sepolia `84532` (default), Arbitrum Sepolia `421614`,
Ethereum Sepolia `11155111`. Token: Circle testnet USDC per chain.

### Endpoints

| Route | Auth | What it does |
|---|---|---|
| `GET /health` | open | chain, contract, live fee read, `mode: "testnet"` |
| `GET /` | open | static UI |
| `POST /account/ensure` | Bearer | initialize agent confidential account |
| `POST /deposit` `{amount}` | Bearer | public USDC → confidential balance |
| `POST /pay` `{recipient, amount, idempotencyKey}` | Bearer | confidential transfer; replaying an idempotency key returns the original receipt without paying twice |
| `GET /balance` | Bearer | agent confidential balance (available/pending) |
| `POST /withdraw` `{amount}` | Bearer | confidential balance → public USDC |

## Run it

```bash
npm install
cp .env.example .env   # fill in throwaway testnet values, chmod 600 .env
npm test               # 9 unit tests, mocked SDK
npm start              # http://localhost:8787
npm run prove          # live Base Sepolia full loop (needs RECIPIENT_PRIVATE_KEY)
```

## Testnet proof — Base Sepolia, 2026-12-26

Throwaway testnet-only wallets (never fund with real money):

- Agent: `0x7b30d677EB19C89d40DA7001C164d3BB2494E32C`
  (reused x402 buyer throwaway; held 19.995 test USDC, funded with
  0.005 test ETH from the player-A throwaway
  `0x4576Fb1b0241362c9a42dF9d858bc5E5f40101A9`,
  [funding tx](https://sepolia.basescan.org/tx/0x7ddd12cf2d2c3d22400fada630cc79016292f9fbfb9f09a17c5a888c2eac9dd7))
- Recipient: `0xeb64b36E274f1280f529d8Cde61EFb0857FbAcfE`
  (reused player-B throwaway)
- Stabletrust contract: `0xb6cdAE7ccfEE03e351694c63436D5c5c073aEF84`
- Test USDC: `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (Circle testnet)
- Live fee read: transfer **1 wei**, withdraw **0** (+ 0 ppm)

Full loop, all receipts status `1` (verified onchain):

1. `ensureAccount` agent + recipient — both exist and finalized.
2. Deposit **0.10** test USDC —
   [0x61f57188…b7bb16](https://sepolia.basescan.org/tx/0x61f571881b1c149d9e4e7286e764c753852bce37043e4bf6d42e15b945b7bb16)
   (block 77005752). Agent confidential balance after: 0.10.
   This leg has 1 plain USDC `Transfer` log, as expected for a public deposit.
3. Confidential pay **0.01** agent → recipient —
   [0xc9ce869a…99b81](https://sepolia.basescan.org/tx/0xc9ce869ab29714eadb053dd5b5b08ad6831b16f9bf1e6e4743874ac375b99b81)
   (block 77005796). **0 plain USDC `Transfer` logs** in the receipt — the
   amount is not exposed as a standard ERC-20 transfer. Recipient
   confidential balance after: 0.01 (pending; the SDK applies pending
   automatically on the next spend/withdraw).
4. Recipient withdraw **0.01** to public USDC —
   [0x3f1e9f38…6949](https://sepolia.basescan.org/tx/0x3f1e9f38d142a4be45cef03104f4ac8dc9f31f955faa6e0821a6d32d2e9f6949)
   (block 77005912). Recipient public USDC after: 0.01.
5. Service smoke test: `GET /health` (mode testnet, live fees),
   authenticated `POST /account/ensure`, `GET /balance` → 0.09 remaining,
   unauthenticated `POST /pay` → 401.

What this proves: the whole deposit → confidential pay → withdraw loop works
end to end on Fairblock Stabletrust testnet with this code, amounts hidden in
the confidential leg, at $0. What it does not prove: mainnet behaviour,
CUSD, the anonymous/unlinkable client (relay access-gated, not used), or
production hardening (rate limits, key management service, monitoring).

## Mainnet — parked

Known live mainnet fee quote (read onchain 2026-12-26, Arbitrum One / Base /
Ethereum): confidential transfer **0.00004 ETH**, withdraw **0.00002 ETH +
10 ppm** of the token, plus gas per transaction. Smallest amount 0.01.

Mainnet needs Joshua's explicit exact-amount approval (token float + fees +
gas + wallet) before any signing, spend, deploy, or hosting. Nothing in this
repo signs or sends on mainnet: the chain allowlist refuses it in code and
tests.
