// Testnet-only configuration. Mainnet is parked: any chain ID outside the
// allowlist below is refused in code, before a client or wallet is created.
export const TESTNET_CHAINS = {
  84532: {
    chainId: 84532,
    name: "Base Sepolia",
    rpcUrl: "https://sepolia.base.org",
    contractAddress: "0xb6cdAE7ccfEE03e351694c63436D5c5c073aEF84",
    // Circle testnet USDC (developers.circle.com USDC contract addresses)
    tokenAddress: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    tokenSymbol: "USDC",
    tokenDecimals: 6,
    explorerTxBase: "https://sepolia.basescan.org/tx/",
  },
  421614: {
    chainId: 421614,
    name: "Arbitrum Sepolia",
    rpcUrl: "https://sepolia-rollup.arbitrum.io/rpc",
    contractAddress: "0x147C6D8cA1a4784Ed76d98b0E3CcA41C38a49A5f",
    tokenAddress: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
    tokenSymbol: "USDC",
    tokenDecimals: 6,
    explorerTxBase: "https://sepolia.arbiscan.io/tx/",
  },
  11155111: {
    chainId: 11155111,
    name: "Ethereum Sepolia",
    rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    contractAddress: "0x5A061604A1d94f4fa9939544707f6B200d6bB5cf",
    tokenAddress: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
    tokenSymbol: "USDC",
    tokenDecimals: 6,
    explorerTxBase: "https://sepolia.etherscan.io/tx/",
  },
};

export const MAINNET_CHAIN_IDS = [1, 8453, 42161];

export function assertTestnetChain(chainId) {
  const id = Number(chainId);
  if (!Number.isInteger(id) || !TESTNET_CHAINS[id]) {
    const err = new Error(
      `Refusing chain ${chainId}: this service is testnet-only ` +
        `(allowed: ${Object.keys(TESTNET_CHAINS).join(", ")}). ` +
        `Mainnet is parked and needs Joshua's exact-amount approval.`,
    );
    err.code = "MAINNET_REFUSED";
    err.status = 400;
    throw err;
  }
  return TESTNET_CHAINS[id];
}

export function loadConfig(env = process.env) {
  const chain = assertTestnetChain(env.CHAIN_ID ?? 84532);
  return {
    ...chain,
    rpcUrl: env.RPC_URL || chain.rpcUrl,
    tokenAddress: env.TOKEN_ADDRESS || chain.tokenAddress,
    port: Number(env.PORT ?? 8787),
    authToken: env.API_AUTH_TOKEN || "",
    agentPrivateKey: env.AGENT_PRIVATE_KEY || "",
    ledgerPath: env.LEDGER_PATH || "",
  };
}

// Amounts: decimal string, minimum 0.01, at most 2 decimal places.
export function parseAmount(amount) {
  if (typeof amount !== "string" && typeof amount !== "number") {
    throw amountError("amount is required (e.g. \"0.01\")");
  }
  const text = String(amount).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw amountError("amount must be a positive number with at most 2 decimal places");
  }
  const cents = Math.round(Number(text) * 100);
  if (!Number.isFinite(cents) || cents < 1) {
    throw amountError("amount must be at least 0.01");
  }
  return { text: (cents / 100).toFixed(2), cents };
}

function amountError(message) {
  const err = new Error(message);
  err.code = "INVALID_AMOUNT";
  err.status = 400;
  return err;
}
