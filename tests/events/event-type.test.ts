import type { StandardSchemaV1 } from "@standard-schema/spec";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { eventType, validatePayload } from "../../src/events/event-type.js";

describe("eventType", () => {
  test("no schema → { name, schema: undefined }", () => {
    const t = eventType("user/signup");
    expect(t.name).toBe("user/signup");
    expect(t.schema).toBeUndefined();
  });

  test("no schema when opts is an empty object", () => {
    const t = eventType("empty", {});
    expect(t.name).toBe("empty");
    expect(t.schema).toBeUndefined();
  });

  test("with schema → schema is attached", () => {
    const schema = z.object({ id: z.string() });
    const t = eventType("user/signup", { schema });
    expect(t.name).toBe("user/signup");
    expect(t.schema).toBe(schema);
  });

  test("name narrows literally", () => {
    const t = eventType("literal-name");
    const _n: "literal-name" = t.name;
    expect(_n).toBe("literal-name");
  });
});

describe("validatePayload", () => {
  test("no schema → passthrough OK result", async () => {
    const result = await validatePayload(undefined, { any: "thing" });
    expect(result).toEqual({ ok: true, data: { any: "thing" } });
  });

  test("sync valid payload returns ok + parsed data", async () => {
    const schema = z.object({ n: z.number() });
    const result = await validatePayload(schema, { n: 7 });
    expect(result).toEqual({ ok: true, data: { n: 7 } });
  });

  test("sync invalid payload returns issues", async () => {
    const schema = z.object({ n: z.number() });
    const result = await validatePayload(schema, { n: "bad" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThan(0);
      expect(result.issues[0]?.message).toMatch(/number/i);
    }
  });

  test("async validator is awaited", async () => {
    const schema: StandardSchemaV1<{ n: number }, { n: number }> = {
      "~standard": {
        version: 1,
        vendor: "unwdk-test",
        validate(value) {
          return Promise.resolve({
            value: value as { n: number },
          });
        },
      },
    };
    const result = await validatePayload(schema, { n: 1 });
    expect(result).toEqual({ ok: true, data: { n: 1 } });
  });

  test("async validator reports issues", async () => {
    const schema: StandardSchemaV1<unknown, unknown> = {
      "~standard": {
        version: 1,
        vendor: "unwdk-test",
        validate() {
          return Promise.resolve({
            issues: [{ message: "always fail" }],
          });
        },
      },
    };
    const result = await validatePayload(schema, 123);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues[0]?.message).toBe("always fail");
    }
  });
});
