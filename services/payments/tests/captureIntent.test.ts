import { describe, expect, it, vi } from "vitest";
import type { Idempotency, Logger } from "@atlas/shared";
import { captureIntentUseCase } from "../src/domain/captureIntent.js";
import type { PaymentIntent } from "../src/types.js";

const intentFixture = (overrides: Partial<PaymentIntent> = {}): PaymentIntent => ({
  id: "11111111-1111-4111-8111-111111111111",
  orderId: "22222222-2222-4222-8222-222222222222",
  amountCents: 2400,
  currency: "USD",
  status: "requires_capture",
  idempotencyKey: "order:22222222-2222-4222-8222-222222222222",
  createdAt: "2026-06-12T00:00:00.000Z",
  updatedAt: "2026-06-12T00:00:00.000Z",
  ...overrides
});

const logger = (): Logger =>
  ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn()
  }) as unknown as Logger;

const coalescingIdempotency = (): Idempotency => {
  const completed = new Map<string, unknown>();
  const inFlight = new Map<string, Promise<unknown>>();

  return {
    async run<T>(key: string, _ttlSec: number, fn: () => Promise<T>) {
      if (completed.has(key)) {
        return { result: completed.get(key) as T, replayed: true };
      }
      const active = inFlight.get(key);
      if (active) {
        return { result: (await active) as T, replayed: true };
      }

      const promise = fn().then((result) => {
        completed.set(key, result);
        return result;
      });
      inFlight.set(key, promise);
      try {
        return { result: (await promise) as T, replayed: false };
      } finally {
        inFlight.delete(key);
      }
    }
  };
};

describe("captureIntentUseCase", () => {
  it("coalesces concurrent capture retries for the same intent", async () => {
    let intent = intentFixture();
    const provider = {
      capture: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { ok: true, providerRef: "psp_single_capture" };
      })
    };
    const attempts = {
      record: vi.fn(async () => null)
    };
    const settlement = {
      postLedgerEntry: vi.fn(async () => undefined)
    };
    const intents = {
      findById: vi.fn(async () => intent),
      updateStatus: vi.fn(async (_id, _from, to: PaymentIntent["status"]) => {
        intent = intentFixture({ status: to });
        return intent;
      })
    };
    const capture = captureIntentUseCase({
      intents: intents as never,
      attempts: attempts as never,
      provider,
      settlement: settlement as never,
      idempotency: coalescingIdempotency(),
      logger: logger()
    });

    const [first, second] = await Promise.all([
      capture(intent.id, "client-retry-key"),
      capture(intent.id, "client-retry-key")
    ]);

    expect(first.status).toBe("succeeded");
    expect(second.status).toBe("succeeded");
    expect(provider.capture).toHaveBeenCalledTimes(1);
    expect(settlement.postLedgerEntry).toHaveBeenCalledTimes(1);
  });
});
