import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Receipt ledger + idempotency store. Receipts never contain keys or
// confidential amounts beyond what the operator themselves submitted.
export class Ledger {
  constructor(path = "") {
    this.path = path;
    this.byIdempotencyKey = new Map();
    this.receipts = [];
    if (path) {
      try {
        const saved = JSON.parse(readFileSync(path, "utf8"));
        for (const r of saved.receipts ?? []) this.#index(r);
      } catch {
        /* first run: no ledger file yet */
      }
    }
  }

  #index(receipt) {
    this.receipts.push(receipt);
    if (receipt.idempotencyKey) this.byIdempotencyKey.set(receipt.idempotencyKey, receipt);
  }

  get(idempotencyKey) {
    return this.byIdempotencyKey.get(idempotencyKey) ?? null;
  }

  record(receipt) {
    this.#index(receipt);
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(this.path, JSON.stringify({ receipts: this.receipts }, null, 2));
    }
    return receipt;
  }
}
