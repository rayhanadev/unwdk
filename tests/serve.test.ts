import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createLocalWorld, type LocalWorld } from "@workflow/world-local";
import { setWorld } from "@workflow/core/runtime";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eventType, serve, Unwdk } from "../src/index.js";
import { __clearRegistry } from "../src/create-function.js";

let dataDir: string;
let world: LocalWorld;

beforeEach(async () => {
  __clearRegistry();
  dataDir = await mkdtemp(join(tmpdir(), "unwdk-serve-test-"));
  world = createLocalWorld({ dataDir, port: 0 });
  setWorld(world);
});

afterEach(async () => {
  await world.clear().catch(() => {});
  await rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
});

describe("serve", () => {
  test("404 for URL outside basePath", async () => {
    const handler = serve({ functions: [] });
    const res = await handler(new Request("https://app/other"));
    expect(res.status).toBe(404);
  });

  test("404 for unknown path under basePath", async () => {
    const handler = serve({ functions: [] });
    const res = await handler(
      new Request("https://app/.well-known/workflow/v1/bogus", { method: "GET" }),
    );
    expect(res.status).toBe(404);
  });

  test("routes /step to stepEntrypoint", async () => {
    const handler = serve({ functions: [] });
    // stepEntrypoint accepts empty body — it'll return a 4xx-ish status from
    // the runtime, but it won't 404. We just check that we reached it.
    const res = await handler(
      new Request("https://app/.well-known/workflow/v1/step", {
        method: "POST",
        body: new Uint8Array(),
      }),
    );
    expect(res.status).not.toBe(404);
  });

  test("routes /flow to workflowEntrypoint", async () => {
    const unwdk = new Unwdk({ id: "serve" });
    const evt = eventType("e");
    unwdk.step("noop", async () => "ok");
    unwdk.createFunction({ id: "fn", trigger: { event: evt } }, async ({ step }) =>
      step.run("noop"),
    );
    const handler = serve({ functions: unwdk._listFunctions() });
    const res = await handler(
      new Request("https://app/.well-known/workflow/v1/flow", {
        method: "POST",
        body: new Uint8Array(),
      }),
    );
    expect(res.status).not.toBe(404);
  });

  test("routes /webhook/:token to workflowEntrypoint", async () => {
    const handler = serve({ functions: [] });
    const res = await handler(
      new Request("https://app/.well-known/workflow/v1/webhook/some-token", {
        method: "POST",
        body: new Uint8Array(),
      }),
    );
    expect(res.status).not.toBe(404);
  });

  test("custom basePath option is honored", async () => {
    const handler = serve({ functions: [], basePath: "/api/wf" });
    const hit = await handler(
      new Request("https://app/api/wf/step", {
        method: "POST",
        body: new Uint8Array(),
      }),
    );
    expect(hit.status).not.toBe(404);
    const miss = await handler(new Request("https://app/api/wf/bogus"));
    expect(miss.status).toBe(404);
  });

  test("trailing slash on basePath is stripped", async () => {
    const handler = serve({ functions: [], basePath: "/api/wf/" });
    const res = await handler(
      new Request("https://app/api/wf/step", {
        method: "POST",
        body: new Uint8Array(),
      }),
    );
    expect(res.status).not.toBe(404);
  });

  test("exact basePath with no sub-path is a 404", async () => {
    const handler = serve({ functions: [] });
    const res = await handler(
      new Request("https://app/.well-known/workflow/v1", { method: "GET" }),
    );
    expect(res.status).toBe(404);
  });
});
