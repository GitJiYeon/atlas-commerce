import { AppError, ConflictError, NotFoundError, type Idempotency, type Logger } from "@atlas/shared";
import type { IntentsRepo } from "../repositories/intentsRepo.js";
import type { AttemptsRepo } from "../repositories/attemptsRepo.js";
import type { PspProvider } from "../provider/pspProvider.js";
import type { SettlementClient } from "../clients/settlementClient.js";
import type { PaymentIntent } from "../types.js";

const CAPTURE_TTL_SEC = 24 * 60 * 60;

export interface CaptureDeps {
  intents: IntentsRepo;
  attempts: AttemptsRepo;
  provider: PspProvider;
  settlement: SettlementClient;
  idempotency: Idempotency;
  logger: Logger;
}

export function captureIntentUseCase(deps: CaptureDeps) {
  return async function captureIntent(intentId: string, idempotencyKey: string): Promise<PaymentIntent> {
    const providerRequestId = `${intentId}:${idempotencyKey}`;
    const { result } = await deps.idempotency.run(
      // Capture is a one-time side effect per intent, even if clients retry with new keys.
      `capture:${intentId}`,
      CAPTURE_TTL_SEC,
      async () => {
        const intent = await deps.intents.findById(intentId);
        if (!intent) throw new NotFoundError("payment intent not found");
        if (intent.status === "succeeded") return intent;
        if (intent.status !== "requires_capture" && intent.status !== "processing") {
          throw new ConflictError(`intent is ${intent.status}`);
        }

        const psp = await deps.provider.capture(providerRequestId, intent.amountCents, intent.currency);
        await deps.attempts.record({
          intentId: intent.id,
          status: psp.ok ? "succeeded" : "failed",
          providerRef: psp.providerRef,
          errorCode: psp.errorCode ?? null,
        });

        if (!psp.ok) {
          await deps.intents.updateStatus(intent.id, ["requires_capture", "processing"], "failed");
          throw new AppError("CAPTURE_DECLINED", 402, psp.errorCode ?? "capture declined");
        }

        // The ledger uses providerRef as its idempotency key, so retries do not double-book revenue.
        await deps.settlement.postLedgerEntry({
          account: "merchant_receivable",
          orderId: intent.orderId,
          paymentIntentId: intent.id,
          amountCents: intent.amountCents,
          currency: intent.currency,
          entryType: "charge",
          externalRef: psp.providerRef,
        });

        const updated = await deps.intents.updateStatus(
          intent.id,
          ["requires_capture", "processing"],
          "succeeded",
        );

        const captured = updated ?? { ...intent, status: "succeeded" as const };
        return { ...captured, providerRef: psp.providerRef };
      },
    );
    return result;
  };
}
