import { createServer as httpCreateServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ethers } from "ethers";
import { ConfidentialTransferClient } from "@fairblock/stabletrust";
import { loadConfig } from "./config.js";
import { createService } from "./service.js";

const here = dirname(fileURLToPath(import.meta.url));
const indexHtml = readFileSync(join(here, "..", "public", "index.html"), "utf8");

// Minimal .env loader (server-side only; values are never logged or returned).
export function loadDotEnv(path = join(here, "..", ".env")) {
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no .env file: rely on real environment */
  }
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createServer({ service, authToken }) {
  const routes = {
    "POST /account/ensure": () => service.ensureAccount(),
    "POST /deposit": (body) => service.deposit(body),
    "POST /pay": (body) => service.pay(body),
    "POST /withdraw": (body) => service.withdraw(body),
    "GET /balance": () => service.balance(),
  };

  return httpCreateServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      const key = `${req.method} ${url.pathname}`;

      if (key === "GET /" || key === "GET /index.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(indexHtml);
      }
      if (key === "GET /health") return sendJson(res, 200, await service.health());

      const handler = routes[key];
      if (!handler) return sendJson(res, 404, { error: "not found", code: "NOT_FOUND" });

      // Every non-health API route needs the bearer token from server env.
      if (!authToken || req.headers.authorization !== `Bearer ${authToken}`) {
        return sendJson(res, 401, { error: "unauthorized", code: "UNAUTHORIZED" });
      }

      const body = req.method === "POST" ? await readJson(req) : {};
      // Keys never travel over HTTP in this design (unlike the hosted
      // Stabletrust API, which takes a privateKey field per request).
      if ("privateKey" in body || "agentPrivateKey" in body || "seed" in body) {
        return sendJson(res, 400, {
          error: "private keys are never accepted over HTTP; they live in server env only",
          code: "KEY_OVER_HTTP_REFUSED",
        });
      }
      return sendJson(res, 200, await handler(body));
    } catch (err) {
      return sendJson(res, err.status ?? 500, {
        error: String(err.message ?? err),
        code: err.code ?? "INTERNAL",
      });
    }
  });
}

export function buildServiceFromEnv(env = process.env) {
  const config = loadConfig(env); // throws on any mainnet chain ID
  if (!config.agentPrivateKey) throw new Error("AGENT_PRIVATE_KEY is required (server env only)");
  if (!config.authToken) throw new Error("API_AUTH_TOKEN is required (server env only)");
  const provider = new ethers.JsonRpcProvider(config.rpcUrl, config.chainId);
  const wallet = new ethers.Wallet(config.agentPrivateKey, provider);
  const client = new ConfidentialTransferClient(config.rpcUrl, config.contractAddress, config.chainId);
  return { config, service: createService({ client, wallet, config }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  loadDotEnv();
  const { config, service } = buildServiceFromEnv();
  createServer({ service, authToken: config.authToken }).listen(config.port, () => {
    console.log(
      `confidential-agent-payer (testnet) listening on :${config.port} — ${config.name} (${config.chainId})`,
    );
  });
}
