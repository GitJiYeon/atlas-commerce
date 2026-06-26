import {
  serviceClient,
  withRetry,
  UpstreamError,
  type Logger,
  type ServiceClient
} from "@atlas/shared";
import { catalogError } from "../domain/errors.js";
import type { FxRate, PaymentsClient, RequestContext } from "./types.js";

interface PaymentsClientConfig {
  baseUrl: string;
  logger: Logger;
}

export function createPaymentsClient(config: PaymentsClientConfig): PaymentsClient {
  const client = serviceClient({
    baseUrl: config.baseUrl,
    service: "payments",
    timeoutMs: 1500
  });

  return new HttpPaymentsClient(client, config.logger);
}

class HttpPaymentsClient implements PaymentsClient {
  constructor(
    private readonly client: ServiceClient,
    private readonly logger: Logger
  ) {}

  async getFxRate(base: string, quote: string, ctx: RequestContext = {}): Promise<FxRate> {
    try {
      const headers = requestHeaders(ctx);
      const rate = await withRetry(
        () =>
          this.client.get<FxRate>(
            `/fx/${encodeURIComponent(base)}/${encodeURIComponent(quote)}`,
            headers ? { headers } : undefined
          ),
        { retries: 2, baseDelayMs: 40 }
      );
      if (!Number.isFinite(Number(rate.rate)) || Number(rate.rate) <= 0) {
        throw catalogError("FX_RATE_INVALID", 502, "FX rate must be positive", { base, quote });
      }
      return rate;
    } catch (error) {
      this.logger.warn("payments fx lookup failed", upstreamLogContext(error, { base, quote }));
      // Fail closed: a missing FX rate must not turn an order into a zero-value charge.
      throw catalogError("FX_RATE_UNAVAILABLE", 502, "FX rate is unavailable", { base, quote });
    }
  }

  async checkReady(): Promise<void> {
    try {
      await withRetry(() => this.client.get<{ status: string }>("/ready"), {
        retries: 2,
        baseDelayMs: 50
      });
    } catch (error) {
      this.logger.warn("payments readiness check failed", upstreamLogContext(error));
      throw catalogError("PAYMENTS_NOT_READY", 503, "Payments service is not ready");
    }
  }
}

function requestHeaders(ctx: RequestContext): Record<string, string> | undefined {
  return ctx.requestId ? { "x-request-id": ctx.requestId } : undefined;
}

function upstreamLogContext(
  error: unknown,
  ctx: Record<string, unknown> = {}
): Record<string, unknown> {
  if (error instanceof UpstreamError) {
    const upstream = error as UpstreamError & { body?: unknown };
    return {
      ...ctx,
      upstreamStatus: upstream.status,
      upstreamBody: upstream.body
    };
  }

  return {
    ...ctx,
    error: error instanceof Error ? error.message : String(error)
  };
}
