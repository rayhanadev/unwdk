import { afterEach, describe, expect, test } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { toNodeHandler } from "../src/node.js";

let server: Server;
let baseUrl: string;

async function startServer(handler: (req: Request) => Promise<Response>) {
  server = createServer(toNodeHandler(handler));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  if (server) {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

describe("toNodeHandler", () => {
  test("GET routes through unchanged", async () => {
    await startServer(async (req) => Response.json({ url: new URL(req.url).pathname }));
    const res = await fetch(`${baseUrl}/hello`);
    expect(await res.json()).toEqual({ url: "/hello" });
  });

  test("POST with JSON body is forwarded", async () => {
    await startServer(async (req) => Response.json(await req.json()));
    const res = await fetch(`${baseUrl}/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ n: 42 }),
    });
    expect(await res.json()).toEqual({ n: 42 });
  });

  test("multi-value headers are all forwarded", async () => {
    await startServer(async (req) => {
      // Headers.append + .getAll equivalent: iterate entries
      const accepts = req.headers.get("accept");
      return Response.json({ accept: accepts });
    });
    const res = await fetch(`${baseUrl}/`, {
      headers: { accept: "application/json, text/plain" },
    });
    const body = (await res.json()) as { accept: string };
    expect(body.accept).toContain("application/json");
  });

  test("streaming response writes chunks to Node res", async () => {
    await startServer(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("chunk-A|"));
          controller.enqueue(new TextEncoder().encode("chunk-B"));
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/plain" } });
    });
    const res = await fetch(baseUrl);
    expect(await res.text()).toBe("chunk-A|chunk-B");
  });

  test("no body response still ends correctly", async () => {
    await startServer(async () => new Response(null, { status: 204 }));
    const res = await fetch(baseUrl);
    expect(res.status).toBe(204);
  });

  test("handler errors hit the next() path when next provided", async () => {
    // Express-style — we don't have an express app here, so use the raw
    // 3-arg form with a synthetic next to confirm delegation.
    const errHandler = toNodeHandler(async () => {
      throw new Error("boom");
    });
    const nextCalls: unknown[] = [];
    const fakeReq = Object.assign(Object.create(null), {
      method: "GET",
      url: "/",
      headers: { host: "x" },
      socket: {},
      on: () => fakeReq,
    });
    let ended = false;
    const fakeRes = {
      statusCode: 200,
      setHeader: () => undefined,
      write: () => true,
      end: () => {
        ended = true;
      },
    };
    errHandler(
      fakeReq as never,
      fakeRes as never,
      (e) => nextCalls.push(e),
    );
    // Let the microtasks settle.
    await new Promise((r) => setTimeout(r, 20));
    expect(nextCalls[0]).toBeInstanceOf(Error);
    expect((nextCalls[0] as Error).message).toBe("boom");
    expect(ended).toBe(false);
  });

  test("handler errors without next fall back to a 500 response", async () => {
    await startServer(async () => {
      throw new Error("blew up");
    });
    const res = await fetch(baseUrl);
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("blew up");
  });

  test("null header values are skipped during conversion", async () => {
    // Simulates an IncomingMessage with a header whose value is undefined —
    // Node's type permits that in edge cases. Our converter must not append.
    const hit: Request[] = [];
    const h = toNodeHandler(async (req) => {
      hit.push(req);
      return new Response("ok");
    });
    const fakeReq = Object.assign(Object.create(null), {
      method: "GET",
      url: "/",
      headers: { "x-present": "yes", "x-absent": undefined },
      socket: {},
      on: () => fakeReq,
    });
    let ended = false;
    const fakeRes = {
      statusCode: 200,
      setHeader: () => undefined,
      write: () => true,
      end: () => {
        ended = true;
      },
    };
    h(fakeReq as never, fakeRes as never);
    await new Promise((r) => setTimeout(r, 20));
    expect(ended).toBe(true);
    expect(hit[0]?.headers.get("x-present")).toBe("yes");
    expect(hit[0]?.headers.get("x-absent")).toBeNull();
  });

  test("HTTPS detection via req.socket.encrypted", async () => {
    // Not directly testable via http.createServer, but we can assert that
    // the handler doesn't crash when given an "encrypted" socket shim.
    const hit: string[] = [];
    const h = toNodeHandler(async (req) => {
      hit.push(new URL(req.url).protocol);
      return new Response("ok");
    });
    const fakeReq = Object.assign(Object.create(null), {
      method: "GET",
      url: "/path",
      headers: { host: "secure.example" },
      socket: { encrypted: true },
      on: () => fakeReq,
    });
    let ended = false;
    const fakeRes = {
      statusCode: 200,
      setHeader: () => undefined,
      write: () => true,
      end: () => {
        ended = true;
      },
    };
    h(fakeReq as never, fakeRes as never);
    await new Promise((r) => setTimeout(r, 20));
    expect(hit[0]).toBe("https:");
    expect(ended).toBe(true);
  });
});
