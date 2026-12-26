import { ethers } from "ethers";
import { assertTestnetChain, parseAmount } from "./config.js";
import { Ledger } from "./ledger.js";

// Core payer logic, with the Stabletrust client injected so unit tests can
// mock it. The agent wallet and its derived ElGamal keys live only in this
// process's memory / server env — never in HTTP requests or responses.
export function createService({ client, wallet, config, ledger = new Ledger(config.ledgerPath) }) {
  assertTestnetChain(config.chainId);
  let agentKeys = null;

  const agentAddress = () => wallet.address;
  const toBaseUnits = (amountText) => ethers.parseUnits(amountText, config.tokenDecimals);
  const txHashOf = (receipt) => receipt?.hash ?? receipt?.transactionHash ?? null;

  function receiptShape(kind, extra = {}) {
    return {
      kind,
      mode: "testnet",
      chainId: config.chainId,
      chain: config.name,
      contractAddress: config.contractAddress,
      tokenAddress: config.tokenAddress,
      agentAddress: agentAddress(),
      createdAt: new Date().toISOString(),
      ...extra,
    };
  }

  async function ensureAgent() {
    if (!agentKeys) agentKeys = await client.ensureAccount(wallet);
    const info = await client.getAccountInfo(agentAddress());
    return receiptShape("account.ensure", {
      exists: Boolean(info?.exists),
      finalized: Boolean(info?.finalized),
    });
  }

  return {
    async health() {
      const [feeToken, transferFee, withdrawFee, withdrawPpm] = await Promise.all([
        client.getFeeToken(),
        client.getNonAnonymousTransferFee(),
        client.getNonAnonymousWithdrawFee(),
        client.getNonAnonymousWithdrawFeePpm(),
      ]);
      return {
        ok: true,
        service: "confidential-agent-payer",
        mode: "testnet",
        chainId: config.chainId,
        chain: config.name,
        contractAddress: config.contractAddress,
        tokenAddress: config.tokenAddress,
        tokenSymbol: config.tokenSymbol,
        agentAddress: agentAddress(),
        feeToken,
        transferFeeWei: String(transferFee),
        withdrawFeeWei: String(withdrawFee),
        withdrawFeePpm: String(withdrawPpm),
        privacy: "amounts and balances are encrypted; wallet addresses stay visible onchain",
      };
    },

    ensureAccount: ensureAgent,

    async deposit({ amount }) {
      const parsed = parseAmount(amount);
      await ensureAgent();
      const receipt = await client.confidentialDeposit(
        wallet,
        config.tokenAddress,
        toBaseUnits(parsed.text),
      );
      return ledger.record(
        receiptShape("deposit", {
          amount: parsed.text,
          txHash: txHashOf(receipt),
          explorerUrl: config.explorerTxBase + txHashOf(receipt),
          status: receipt?.status ?? null,
        }),
      );
    },

    async pay({ recipient, amount, idempotencyKey }) {
      if (!idempotencyKey || typeof idempotencyKey !== "string") {
        const err = new Error("idempotencyKey is required for /pay");
        err.code = "IDEMPOTENCY_KEY_REQUIRED";
        err.status = 400;
        throw err;
      }
      const replay = ledger.get(idempotencyKey);
      if (replay) return { ...replay, idempotentReplay: true };

      const parsed = parseAmount(amount);
      if (!ethers.isAddress(recipient ?? "")) {
        const err = new Error("recipient must be a valid EVM address");
        err.code = "INVALID_RECIPIENT";
        err.status = 400;
        throw err;
      }
      const recipientInfo = await client.getAccountInfo(recipient);
      if (!recipientInfo?.exists) {
        const err = new Error(
          "recipient has no confidential account yet; they must initialize one before they can be paid",
        );
        err.code = "RECIPIENT_NOT_INITIALIZED";
        err.status = 422;
        throw err;
      }
      await ensureAgent();
      const receipt = await client.confidentialTransfer(
        wallet,
        recipient,
        config.tokenAddress,
        toBaseUnits(parsed.text),
      );
      return ledger.record(
        receiptShape("pay", {
          recipient,
          amount: parsed.text,
          idempotencyKey,
          txHash: txHashOf(receipt),
          explorerUrl: config.explorerTxBase + txHashOf(receipt),
          status: receipt?.status ?? null,
        }),
      );
    },

    async balance() {
      await ensureAgent();
      const bal = await client.getConfidentialBalance(
        agentAddress(),
        agentKeys.privateKey,
        config.tokenAddress,
      );
      const fmt = (v) =>
        v === undefined || v === null ? null : ethers.formatUnits(BigInt(Math.trunc(Number(v))), config.tokenDecimals);
      return receiptShape("balance", {
        amount: fmt(bal?.amount),
        available: fmt(bal?.available?.amount ?? bal?.available),
        pending: fmt(bal?.pending?.amount ?? bal?.pending),
      });
    },

    async withdraw({ amount }) {
      const parsed = parseAmount(amount);
      await ensureAgent();
      const receipt = await client.withdraw(wallet, config.tokenAddress, toBaseUnits(parsed.text));
      return ledger.record(
        receiptShape("withdraw", {
          amount: parsed.text,
          txHash: txHashOf(receipt),
          explorerUrl: config.explorerTxBase + txHashOf(receipt),
          status: receipt?.status ?? null,
        }),
      );
    },
  };
}
