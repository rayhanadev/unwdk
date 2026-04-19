import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { EventType } from "../types.js";

/**
 * Define a typed event. The returned object is both a runtime value (used as a
 * trigger marker) and a type carrier for handler inference and `Unwdk.send`.
 *
 *   const userSignup = eventType("user/signup", {
 *     schema: z.object({ userId: z.string(), email: z.string().email() }),
 *   });
 *
 *   unwdk.createFunction({ trigger: { event: userSignup }, ... }, handler);
 *   unwdk.send({ name: "user/signup", data: { userId, email } });
 */
export function eventType<Name extends string>(
  name: Name,
  opts?: { schema?: undefined },
): EventType<Name, undefined>;
export function eventType<Name extends string, Schema extends StandardSchemaV1>(
  name: Name,
  opts: { schema: Schema },
): EventType<Name, Schema>;
export function eventType<Name extends string, Schema extends StandardSchemaV1 | undefined>(
  name: Name,
  opts?: { schema?: Schema },
): EventType<Name, Schema> {
  return {
    name,
    schema: opts?.schema as Schema,
  };
}

/**
 * Validate a payload against a Standard Schema. Synchronous for the happy path;
 * falls back to `await` for async validators.
 */
export async function validatePayload(
  schema: StandardSchemaV1 | undefined,
  data: unknown,
): Promise<{ ok: true; data: unknown } | { ok: false; issues: readonly StandardSchemaV1.Issue[] }> {
  if (!schema) return { ok: true, data };
  let result = schema["~standard"].validate(data);
  if (result instanceof Promise) result = await result;
  if ("issues" in result && result.issues) {
    return { ok: false, issues: result.issues };
  }
  return { ok: true, data: (result as { value: unknown }).value };
}
