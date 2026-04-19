import { registerStepFunction } from "@workflow/core/private";

/**
 * WDK's VM installs `Request.prototype.{arrayBuffer,json,text}` as step
 * invocations. The implementations aren't shipped by @workflow/core — the
 * compiler normally emits them per-module. We register a single global copy
 * under names that `getBuiltinResponseStepAlias` can alias-resolve
 * (it matches by `endsWith("//{builtin}")`).
 */
let installed = false;

export function installBuiltins(): void {
  if (installed) return;
  installed = true;

  const arrayBufferStep = async function (this: Request): Promise<ArrayBuffer> {
    return this.arrayBuffer();
  };
  const jsonStep = async function (this: Request): Promise<unknown> {
    return this.json();
  };
  const textStep = async function (this: Request): Promise<string> {
    return this.text();
  };

  registerStepFunction(
    "step//unwdk/builtins//__builtin_response_array_buffer",
    arrayBufferStep as never
  );
  registerStepFunction(
    "step//unwdk/builtins//__builtin_response_json",
    jsonStep as never
  );
  registerStepFunction(
    "step//unwdk/builtins//__builtin_response_text",
    textStep as never
  );
}
