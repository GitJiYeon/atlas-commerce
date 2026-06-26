import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { Logger } from "@atlas/shared";
import { createPaymentsClient } from "../src/clients/payments.js";

const logger = (): Logger =>
  ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn()
  }) as unknown as Logger;

const withServer = async <T>(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  run: (baseUrl: string) => Promise<T>
): Promise<T> => {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test server did not bind to a TCP port");
  }

  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
};

describe("catalog payments client", () => {
  it("requests KRW FX rates without changing the currency code", async () => {
    let seenPath = "";
    await withServer(
      (req, res) => {
        seenPath = req.url ?? "";
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            base: "USD",
            quote: "KRW",
            rate: 1365.42,
            fetchedAt: "2026-01-01T00:00:00.000Z"
          })
        );
      },
      async (baseUrl) => {
        const client = createPaymentsClient({ baseUrl, logger: logger() });

        const fx = await client.getFxRate("USD", "KRW");

        expect(seenPath).toBe("/fx/USD/KRW");
        expect(fx.rate).toBe(1365.42);
      }
    );
  });

  it("fails closed when FX lookup returns a zero rate", async () => {
    await withServer(
      (_req, res) => {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            base: "USD",
            quote: "KRW",
            rate: 0,
            fetchedAt: "2026-01-01T00:00:00.000Z"
          })
        );
      },
      async (baseUrl) => {
        const client = createPaymentsClient({ baseUrl, logger: logger() });

        await expect(client.getFxRate("USD", "KRW")).rejects.toMatchObject({
          code: "FX_RATE_UNAVAILABLE"
        });
      }
    );
  });
});
