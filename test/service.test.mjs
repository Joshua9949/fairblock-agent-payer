import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestnetChain, loadConfig, parseAmount, TESTNET_CHAINS } from "../src/config.js";
import { createService } from "../src/service.js";
import { createServer } from "../src/server.js";
import { Ledger } from "../src/ledger.js";

const AGENT = "0x7b30d677EB19C89d40DA7001C164d3BB2494E32C";
const RECIPIENT = "0xeb64b36E274f1280f529d8Cde61EFb0857FbAcfE";

function mockClient(overrides = {}) {
  const calls = [];
  const client = {
    calls,
    async getFeeToken() { return "0x0000000000000000000000000000000000000000"; },
    async getNonAnonymousTransferFee() { return 1n; },
    async getNonAnonymousWithdrawFee() { return 0n; },
    async getNonAnonymousWithdrawFeePpm() { return 0n; },
    async ensureAccount(wallet) {
      calls.push(["ensureAccount", wallet.address]);
      return { publicKey: "pub", privateKey: "elgamal-secret-never-returned" };
    },
    async getAccountInfo(address) {
      calls.push(["getAccountInfo", address]);
      return { exists: true, finalized: true };
    },
    async confidentialDeposit(wallet, token, amount) {
      calls.push(["deposit", token, String(amount)]);
      return { hash: "0xdep", status: 1 };
    },
    async confidentialTransfer(wallet, recipient, token, amount) {
      calls.push(["transfer", recipient, token, String(amount)]);
      return { hash: "0xpay", status: 1 };
    },
    async withdraw(wallet, token, amount) {
      calls.push(["withdraw", token, String(amount)]);
      return { hash: "0xwd", status: 1 };
    },
    async getConfidentialBalance() {
      return { amount: 10000, available: { amount: 10000 }, pending: { amount: 0 } };
    },
    ...overrides,
  };
  return client;
}

function makeService(client = mockClient()) {
  const config = loadConfig({ CHAIN_ID: "84532" });
  const wallet = { address: AGENT };
  return { client, service: createService({ client, wallet, config, ledger: new Ledger() }) };
}

test("mainnet chain IDs are refused in config", () => {
  for (const id of [1, 8453, 42161, 137, 0, "mainnet"]) {
    assert.throws(() => assertTestnetChain(id), /testnet-only/);
    assert.throws(() => loadConfig({ CHAIN_ID: String(id) }), /testnet-only/);
  }
  for (const id of [84532, 421614, 11155111]) {
    assert.equal(assertTestnetChain(id).chainId, id);
  }
  assert.equal(TESTNET_CHAINS[84532].contractAddress, "0xb6cdAE7ccfEE03e351694c63436D5c5c073aEF84");
});

test("amount validation: min 0.01, max 2dp", () => {
  assert.deepEqual(parseAmount("0.01"), { text: "0.01", cents: 1 });
  assert.deepEqual(parseAmount("1.5"), { text: "1.50", cents: 150 });
  for (const bad of ["0", "0.00", "0.001", "1.234", "-1", "abc", "", null, undefined]) {
    assert.throws(() => parseAmount(bad), (e) => e.code === "INVALID_AMOUNT", String(bad));
  }
});

test("health reports testnet mode, contract and live fees", async () => {
  const { service } = makeService();
  const h = await service.health();
  assert.equal(h.mode, "testnet");
  assert.equal(h.chainId, 84532);
  assert.equal(h.transferFeeWei, "1");
  assert.equal(h.withdrawFeeWei, "0");
  assert.match(h.privacy, /addresses stay visible/);
});

test("pay: recipient check, transfer in base units, ledger receipt shape", async () => {
  const { client, service } = makeService();
  const receipt = await service.pay({ recipient: RECIPIENT, amount: "0.01", idempotencyKey: "k1" });
  assert.equal(receipt.kind, "pay");
  assert.equal(receipt.mode, "testnet");
  assert.equal(receipt.txHash, "0xpay");
  assert.equal(receipt.amount, "0.01");
  assert.equal(receipt.recipient, RECIPIENT);
  assert.equal(receipt.idempotencyKey, "k1");
  assert.ok(receipt.explorerUrl.endsWith("0xpay"));
  assert.ok(receipt.createdAt);
  const transfer = client.calls.find((c) => c[0] === "transfer");
  assert.equal(transfer[3], "10000"); // 0.01 USDC at 6 decimals
  assert.ok(!JSON.stringify(receipt).includes("elgamal-secret"));
});

test("pay: idempotent replay does not transfer twice", async () => {
  const { client, service } = makeService();
  const first = await service.pay({ recipient: RECIPIENT, amount: "0.01", idempotencyKey: "dup" });
  const second = await service.pay({ recipient: RECIPIENT, amount: "0.01", idempotencyKey: "dup" });
  assert.equal(second.txHash, first.txHash);
  assert.equal(second.idempotentReplay, true);
  assert.equal(client.calls.filter((c) => c[0] === "transfer").length, 1);
});

test("pay: missing idempotency key and bad recipient are rejected", async () => {
  const { service } = makeService();
  await assert.rejects(
    () => service.pay({ recipient: RECIPIENT, amount: "0.01" }),
    (e) => e.code === "IDEMPOTENCY_KEY_REQUIRED",
  );
  await assert.rejects(
    () => service.pay({ recipient: "nope", amount: "0.01", idempotencyKey: "k" }),
    (e) => e.code === "INVALID_RECIPIENT",
  );
  await assert.rejects(
    () => service.pay({ recipient: RECIPIENT, amount: "0.001", idempotencyKey: "k2" }),
    (e) => e.code === "INVALID_AMOUNT",
  );
});

test("pay: recipient without confidential account gets a clear 422", async () => {
  const client = mockClient({
    async getAccountInfo() { return { exists: false, finalized: false }; },
  });
  const { service } = makeService(client);
  await assert.rejects(
    () => service.pay({ recipient: RECIPIENT, amount: "0.01", idempotencyKey: "k3" }),
    (e) => e.code === "RECIPIENT_NOT_INITIALIZED" && e.status === 422,
  );
  assert.equal(client.calls.filter((c) => c[0] === "transfer").length, 0);
});

test("deposit, balance and withdraw shapes; keys never returned", async () => {
  const { service } = makeService();
  const dep = await service.deposit({ amount: "0.10" });
  assert.equal(dep.kind, "deposit");
  assert.equal(dep.txHash, "0xdep");
  const bal = await service.balance();
  assert.equal(bal.amount, "0.01");
  assert.equal(bal.available, "0.01");
  assert.equal(bal.pending, "0.0");
  const wd = await service.withdraw({ amount: "0.01" });
  assert.equal(wd.kind, "withdraw");
  for (const out of [dep, bal, wd]) {
    assert.ok(!JSON.stringify(out).includes("elgamal-secret"));
    assert.ok(!("privateKey" in out));
  }
});

test("HTTP: auth required, privateKey over HTTP refused, health open", async () => {
  const { service } = makeService();
  const server = createServer({ service, authToken: "test-token" });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).mode, "testnet");

    const noAuth = await fetch(`${base}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipient: RECIPIENT, amount: "0.01", idempotencyKey: "h1" }),
    });
    assert.equal(noAuth.status, 401);

    const keyOverHttp = await fetch(`${base}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-token" },
      body: JSON.stringify({ recipient: RECIPIENT, amount: "0.01", idempotencyKey: "h2", privateKey: "0xabc" }),
    });
    assert.equal(keyOverHttp.status, 400);
    assert.equal((await keyOverHttp.json()).code, "KEY_OVER_HTTP_REFUSED");

    const ok = await fetch(`${base}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer test-token" },
      body: JSON.stringify({ recipient: RECIPIENT, amount: "0.01", idempotencyKey: "h3" }),
    });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).txHash, "0xpay");

    const ui = await fetch(`${base}/`);
    assert.match(await ui.text(), /Built by Joshua\./);
  } finally {
    server.close();
  }
});
