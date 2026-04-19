import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Convert a web-standard `(req: Request) => Promise<Response>` handler into a
 * Node `(req, res, next?)` handler usable with Express, connect, or raw
 * `http.createServer(...)`.
 *
 *     import { serve } from "unwdk";
 *     import { toNodeHandler } from "unwdk/node";
 *
 *     const handler = toNodeHandler(serve({ functions }));
 *     app.use("/.well-known/workflow/v1", handler);  // Express
 *
 * Converts method, URL, headers, and body. Intended for legacy Node apps —
 * Vercel / Next.js / Bun / Hono speak the Fetch API natively and don't need
 * this adapter.
 */
export function toNodeHandler(
  handler: (req: Request) => Promise<Response>,
): (req: IncomingMessage, res: ServerResponse, next?: (err?: unknown) => void) => void {
  return (req, res, next) => {
    void (async () => {
      try {
        const webReq = nodeToRequest(req);
        const webRes = await handler(webReq);
        await writeResponseToNode(webRes, res);
      } catch (err) {
        if (next) {
          next(err);
        } else {
          res.statusCode = 500;
          res.end((err as Error).message ?? "internal error");
        }
      }
    })();
  };
}

function nodeToRequest(req: IncomingMessage): Request {
  const host = req.headers.host ?? "localhost";
  const protocol = "encrypted" in req.socket && req.socket.encrypted ? "https" : "http";
  const url = `${protocol}://${host}${req.url ?? "/"}`;

  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const v of value) headers.append(key, v);
    } else if (value != null) {
      headers.set(key, value);
    }
  }

  const method = (req.method ?? "GET").toUpperCase();
  const init: RequestInit = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    // Stream the incoming body straight through.
    init.body = new ReadableStream<Uint8Array>({
      start(controller) {
        req.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
        req.on("end", () => controller.close());
        req.on("error", (err) => controller.error(err));
      },
    });
    // Required by the Fetch spec when body is a stream.
    (init as { duplex?: string }).duplex = "half";
  }

  return new Request(url, init);
}

async function writeResponseToNode(webRes: Response, nodeRes: ServerResponse): Promise<void> {
  nodeRes.statusCode = webRes.status;
  webRes.headers.forEach((value, key) => {
    nodeRes.setHeader(key, value);
  });

  if (!webRes.body) {
    nodeRes.end();
    return;
  }

  const reader = webRes.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) nodeRes.write(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  nodeRes.end();
}
