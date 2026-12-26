// Live testnet proof: full confidential loop on Base Sepolia (default).
// Requires server env AGENT_PRIVATE_KEY + API_AUTH_TOKEN, and
// RECIPIENT_PRIVATE_KEY for the throwaway recipient. Keys are never printed.
// Testnet only — loadConfig refuses every mainnet chain ID.
import { ethers } from "ethers";
import { ConfidentialTransferClient } from "@fairblock/stabletrust";
import { loadConfig } from "../src/config.js";
import { createService } from "../src/service.js";
import { loadDotEnv } from "../src/server.js";

loadDotEnv();
const config = loadConfig();
if (!config.agentPrivateKey) throw new Error("AGENT_PRIVATE_KEY missing");
if (!process.env.RECIPIENT_PRIVATE_KEY) throw new Error("RECIPIENT_PRIVATE_KEY missing");

const provider = new ethers.JsonRpcProvider(config.rpcUrl, config.chainId);
const agent = new ethers.Wallet(config.agentPrivateKey, provider);
const recipient = new ethers.Wallet(process.env.RECIPIENT_PRIVATE_KEY, provider);
const client = new ConfidentialTransferClient(config.rpcUrl, config.contractAddress, config.chainId);
const service = createService({ client, wallet: agent, config });
const usdc = new ethers.Contract(
  config.tokenAddress,
  ["function balanceOf(address) view returns (uint256)"],
  provider,
);

const out = { chain: config.name, chainId: config.chainId, agent: agent.address, recipient: recipient.address, steps: {} };
const log = (label, value) => { out.steps[label] = value; console.log(label, JSON.stringify(value)); };

log("health", await service.health());
log("funding", {
  agentEth: ethers.formatEther(await provider.getBalance(agent.address)),
  agentUsdc: ethers.formatUnits(await usdc.balanceOf(agent.address), 6),
  recipientEth: ethers.formatEther(await provider.getBalance(recipient.address)),
  recipientUsdc: ethers.formatUnits(await usdc.balanceOf(recipient.address), 6),
});

log("ensureAgent", await service.ensureAccount());
const recipientKeys = await client.ensureAccount(recipient);
const recipientInfo = await client.getAccountInfo(recipient.address);
log("ensureRecipient", { exists: Boolean(recipientInfo.exists), finalized: Boolean(recipientInfo.finalized) });

log("deposit", await service.deposit({ amount: "0.10" }));
log("agentBalanceAfterDeposit", await service.balance());

const payReceipt = await service.pay({
  recipient: recipient.address,
  amount: "0.01",
  idempotencyKey: `proof-${Date.now()}`,
});
log("pay", payReceipt);

const recipientBal = await client.getConfidentialBalance(
  recipient.address,
  recipientKeys.privateKey,
  config.tokenAddress,
);
log("recipientConfidentialBalance", {
  amount: ethers.formatUnits(BigInt(Math.trunc(Number(recipientBal.amount))), 6),
  available: ethers.formatUnits(BigInt(Math.trunc(Number(recipientBal.available?.amount ?? recipientBal.available))), 6),
  pending: ethers.formatUnits(BigInt(Math.trunc(Number(recipientBal.pending?.amount ?? recipientBal.pending))), 6),
});

const withdrawReceipt = await client.withdraw(
  recipient,
  config.tokenAddress,
  ethers.parseUnits("0.01", 6),
);
log("recipientWithdraw", {
  txHash: withdrawReceipt.hash,
  status: withdrawReceipt.status,
  explorerUrl: config.explorerTxBase + withdrawReceipt.hash,
});
log("recipientUsdcAfterWithdraw", ethers.formatUnits(await usdc.balanceOf(recipient.address), 6));

// Verify every recorded tx onchain and inspect the pay tx logs: a plain
// ERC-20 Transfer log from the USDC contract would expose the amount.
const transferTopic = ethers.id("Transfer(address,address,uint256)");
for (const [label, hash] of [
  ["deposit", out.steps.deposit.txHash],
  ["pay", payReceipt.txHash],
  ["recipientWithdraw", withdrawReceipt.hash],
]) {
  const receipt = await provider.getTransactionReceipt(hash);
  const plainTransfers = receipt.logs.filter(
    (l) => l.address.toLowerCase() === config.tokenAddress.toLowerCase() && l.topics[0] === transferTopic,
  );
  log(`verify:${label}`, {
    status: receipt.status,
    blockNumber: receipt.blockNumber,
    logCount: receipt.logs.length,
    plainUsdcTransferLogs: plainTransfers.length,
  });
}

console.log("\nPROOF_JSON " + JSON.stringify(out));
