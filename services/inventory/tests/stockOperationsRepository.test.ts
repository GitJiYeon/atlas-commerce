import type { Db } from "@atlas/shared";
import { describe, expect, it } from "vitest";
import { StockOperationsRepository } from "../src/repositories/stockOperationsRepository.js";

class SequenceDb implements Db {
  readonly calls: { sql: string; params?: unknown[] }[] = [];

  constructor(private readonly responses: unknown[][]) {}

  async query<R>(sql: string, params?: unknown[]): Promise<R[]> {
    this.calls.push(params === undefined ? { sql } : { sql, params });
    return (this.responses.shift() ?? []) as R[];
  }

  async withTx<R>(fn: (tx: Db) => Promise<R>): Promise<R> {
    return fn(this);
  }

  async close(): Promise<void> {}
}

const transferInput = {
  transferId: "11111111-1111-4111-8111-111111111111",
  sourceWarehouseId: "22222222-2222-4222-8222-222222222222",
  destinationWarehouseId: "33333333-3333-4333-8333-333333333333",
  productId: "44444444-4444-4444-8444-444444444444",
  qty: 3,
  reason: "rebalance"
};

describe("StockOperationsRepository", () => {
  it("transfers only available stock from the source warehouse", async () => {
    const db = new SequenceDb([
      [{ warehouseId: transferInput.sourceWarehouseId, productId: transferInput.productId, onHand: 7, reserved: 4 }],
      [{ warehouseId: transferInput.destinationWarehouseId, productId: transferInput.productId, onHand: 12, reserved: 0 }],
      [{ id: "source-movement" }],
      [{ id: "destination-movement" }]
    ]);

    await new StockOperationsRepository(db).transferStock(transferInput, {
      source: "55555555-5555-4555-8555-555555555555",
      destination: "66666666-6666-4666-8666-666666666666"
    });

    const sourceUpdate = db.calls[0]!.sql;
    expect(sourceUpdate).toContain("on_hand = on_hand - $3");
    expect(sourceUpdate).toContain("on_hand - reserved >= $3");
  });

  it("does not write destination stock or movements when source availability is short", async () => {
    const db = new SequenceDb([[]]);

    const result = await new StockOperationsRepository(db).transferStock(transferInput, {
      source: "55555555-5555-4555-8555-555555555555",
      destination: "66666666-6666-4666-8666-666666666666"
    });

    expect(result).toBeNull();
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0]!.sql).toContain("on_hand - reserved >= $3");
  });
});
