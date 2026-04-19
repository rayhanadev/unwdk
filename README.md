# unwdk

An Inngest-style SDK for [Vercel Workflow](https://vercel.com/docs/workflow) that doesn't use the [Workflow DevKit](https://github.com/vercel/workflow) compiler. Writes the same event log, mounts at the same HTTP paths, and shows up in the same dashboard — just with `createFunction`/`step.run` authoring instead of `"use workflow"`/`"use step"` directives.

## Install

```bash
bun add unwdk
```

Node ≥ 20.

## Quick start

```ts
// unwdk/client.ts
import { Unwdk, eventType } from "unwdk";
import { z } from "zod";

export const userSignup = eventType("user/signup", {
  schema: z.object({ userId: z.string(), email: z.string().email() }),
});

export const unwdk = new Unwdk<typeof userSignup>({ id: "my-app" });

export const sendWelcome = unwdk.step("sendWelcome", async (email: string) => {
  await fetch("https://api.sendgrid.com/v3/mail/send", { /* ... */ });
});

export const onSignup = unwdk.createFunction(
  { id: "on-signup", trigger: { event: userSignup } },
  async ({ event, step }) => {
    await step.sleep("grace", "1 hour");
    await step.run(sendWelcome, event.data.email);
    return { userId: event.data.userId };
  },
);

export const functions = [onSignup];
```

```ts
// app/.well-known/workflow/v1/[...path]/route.ts
import { serve } from "unwdk";
import { functions } from "@/unwdk/client";

const handler = serve({ functions });
export const GET = handler;
export const POST = handler;
export const PUT = handler;
```

```ts
// anywhere in the app
import { unwdk } from "@/unwdk/client";

await unwdk.send({
  name: "user/signup",
  data: { userId: "u_42", email: "a@b.co" },
});
```

## Configuration

### Environment variables

Inherited from `@workflow/world-vercel`, unchanged from WDK:

| Variable                  | Description                                                            |
| ------------------------- | ---------------------------------------------------------------------- |
| `VERCEL_URL`              | Set by Vercel; used to build callback URLs. No local override needed.  |
| `VERCEL_DEPLOYMENT_ID`    | Set by Vercel; selects the prod `world` implementation.                |
| `WORKFLOW_TARGET_WORLD`   | `"local"` / `"vercel"` / custom. Auto-detected on Vercel.              |
| `WORKFLOW_LOCAL_DATA_DIR` | Where the local world stores event logs. Default `.workflow-data/`.    |

### `new Unwdk(opts)`

```ts
new Unwdk<Events>({ id: string });
```

### `createFunction(opts, handler)`

```ts
unwdk.createFunction(
  {
    id: string;          // unique per client
    name?: string;       // display name
    trigger: { event: EventType } | { cron: string };
  },
  async ({ event, step, runId, attempt }) => { /* ... */ }
);
```

### `unwdk.step(id, fn, opts?)`

```ts
unwdk.step<Args, Result>(
  id: string,
  fn: (...args: Args) => Promise<Result>,
  opts?: { maxRetries?: number },
): StepHandle<Args, Result>
```

The variable you assign the handle to must match the id so the runtime source rewrite resolves correctly, or use `step.run("id", ...args)` explicitly.

## Routes

`serve()` mounts exactly what WDK mounts — nothing else:

| Method | Path (under `basePath`)          | Handler                                     |
| ------ | -------------------------------- | ------------------------------------------- |
| POST   | `/step`                          | `@workflow/core` `stepEntrypoint`           |
| POST   | `/flow`                          | `@workflow/core` `workflowEntrypoint`       |
| POST   | `/webhook/:token`                | `resumeWebhook` via the workflow entrypoint |

`basePath` defaults to `/.well-known/workflow/v1`, matching WDK. Deployments are indistinguishable to Vercel's Workflow platform.

## Features

- Event and cron triggers with Standard Schema v1 (Zod, Valibot, ArkType) validation on `send`.
- `step.run`, `step.sleep`, `step.waitForEvent` (returns a `Hook<T>` with token echo + iteration), `step.waitForWebhook` (public URL).
- Class instances that round-trip through the event log via `defineClass(id, Cls)`.
- Streaming via `getWritable` inside step bodies, read back with `run.readable`.
- Offline test harness (`createTestHarness`) and a Node adapter for Express / raw `http`.

## Caveats vs. WDK

Things WDK's compiler provides that a runtime-only SDK can't replicate exactly:

- **No implicit closure capture in step callbacks.** WDK's compiler hoists nested step functions to module scope and serializes captured variables via `WORKFLOW_STEP_CONTEXT_STORAGE`. unwdk doesn't, so steps must be declared at module level with `unwdk.step()` and read everything from their arguments.
- **Step IDs are user-assigned, not source-location-derived.** WDK generates `step//./path/file//fnName` from where the function lives on disk, so refactors preserve memoization. unwdk uses `step//unwdk/module//<your-id>`, which means renaming an id breaks in-flight runs. Pick ids deliberately and don't change them.
- **The var name must match the step id.** `const foo = unwdk.step("foo", …)` is rewritten to `step.run("foo", …)` at registration time. If the variable name and id drift, use the explicit string form (`step.run("foo", …)`) or unwdk throws "step not registered" at runtime.
- **No free-form `sleep` / `createHook` / `createWebhook` calls in workflow bodies.** WDK lets you `import { sleep } from "workflow"` and call it anywhere inside a workflow function. unwdk only exposes these through the `step` proxy.
- **Custom serialization classes must be registered explicitly.** WDK's compiler scans for `[WORKFLOW_SERIALIZE]` / `[WORKFLOW_DESERIALIZE]` statics and wires each class automatically. unwdk requires `defineClass(id, Cls)`. The class source must be self-contained — whatever it references has to exist inside the workflow VM, because `cls.toString()` is injected into the bundle.
- **Directive-based authoring doesn't work.** `"use workflow"` and `"use step"` are treated as normal string expressions.
- **Minification-sensitive.** Since unwdk parses `handler.toString()` to rewrite `step.run(handle, …)` calls, aggressive minifier settings that mangle `step`, `run`, or the handle identifier can break the rewrite. Mark the handler file as preserve-names if you bundle with anything other than Next.js / Vercel defaults.
- **No compile-time errors for VM-unsafe code.** WDK's compiler reports illegal workflow-body calls (`fetch`, `setTimeout`) as build errors. unwdk discovers them at runtime when the VM throws.

## Migrating from WDK

unwdk deploys over existing WDK infrastructure. The event log, the queue, the dashboard, and the `/.well-known/workflow/v1/*` routes are unchanged. What changes is how you write workflow files.

### 1. Strip the build-side plumbing

```diff
- // next.config.ts
- import withWorkflow from "@workflow/next";
- export default withWorkflow({ /* ... */ });
+ // next.config.ts
+ export default { /* ... */ };
```

```diff
  // package.json
  {
    "dependencies": {
-     "@workflow/next": "^4",
-     "@workflow/swc-plugin": "^4",
      "@workflow/core": "^4",
      "@workflow/errors": "^4",
      "@workflow/world-vercel": "^4",
+     "unwdk": "^0"
    }
  }
```

Delete the auto-generated `app/.well-known/workflow/v1/**/route.ts` files the Next.js plugin created — they'll be replaced by one catch-all.

### 2. Replace directive functions with module-level declarations

WDK's style:

```ts
// workflows/send-welcome.ts  (BEFORE)
async function sendWelcome(user: User): Promise<void> {
  "use step";
  await fetch("https://api.sendgrid.com/v3/mail/send", { /* ... */ });
}

export async function onSignup(event: SignupEvent) {
  "use workflow";
  await sendWelcome(event.user);
  return { ok: true };
}
```

unwdk equivalent:

```ts
// unwdk/functions/on-signup.ts  (AFTER)
import { unwdk } from "../client";
import { signup } from "../events";

const sendWelcome = unwdk.step("sendWelcome", async (user: User) => {
  await fetch("https://api.sendgrid.com/v3/mail/send", { /* ... */ });
});

export const onSignup = unwdk.createFunction(
  { id: "on-signup", trigger: { event: signup } },
  async ({ event, step }) => {
    await step.run(sendWelcome, event.data.user);
    return { ok: true };
  },
);
```

Rules of thumb:

- Every step function moves to module scope and is created with `unwdk.step(id, fn)`. Pick the id *once*, forever — changing it breaks in-flight runs.
- Make the variable name match the id (`const sendWelcome = unwdk.step("sendWelcome", …)`). If that's awkward, use the string form: `await step.run("sendWelcome", user)`.
- Workflow functions become `unwdk.createFunction({ id, trigger }, handler)`; the handler signature is `({ event, step, runId, attempt }) => …`.

### 3. Rewrite closure-captured steps

If the WDK code relied on closing over workflow-scope variables:

```ts
export async function processOrder(order: Order) {
  "use workflow";
  const apiBase = chooseRegion(order.country);   // workflow-scope
  async function chargeCard() {
    "use step";
    return await fetch(`${apiBase}/charge`);      // captured by the compiler
  }
  await chargeCard();
}
```

Pass everything explicitly:

```ts
const chargeCard = unwdk.step("chargeCard", async (apiBase: string) => {
  return fetch(`${apiBase}/charge`);
});

export const processOrder = unwdk.createFunction(
  { id: "process-order", trigger: { event: orderPlaced } },
  async ({ event, step }) => {
    const apiBase = chooseRegion(event.data.country);   // still inside the workflow VM
    await step.run(chargeCard, apiBase);
  },
);
```

Anything computed in the workflow body stays in scope of the workflow body — it's just not visible to steps. If `chooseRegion` has side effects or is non-deterministic, wrap *it* in a step too.

### 4. Rewrite free-form runtime calls

WDK lets you `import { sleep, createHook, createWebhook } from "workflow"` and call them anywhere in a workflow body. Route them through `step`:

```diff
- import { sleep, createHook } from "workflow";
- await sleep("1 hour");
- const hook = createHook<Payload>({ token: `verify:${userId}` });
- const data = await hook;
+ await step.sleep("grace", "1 hour");
+ const hook = step.waitForEvent<Payload>("verify", { token: `verify:${userId}` });
+ const data = await hook;
```

`resumeHook` and `resumeWebhook` stay the same — import them from `"unwdk"` in the API route that feeds payloads into the run.

### 5. Re-register custom serde classes

WDK's compiler auto-detects classes with `[WORKFLOW_SERIALIZE]` statics. In unwdk, add one line per class:

```ts
import { defineClass } from "unwdk";
import { Money } from "./money";  // the class itself is unchanged

defineClass("Money", Money);
```

Keep the class id string stable — it's embedded in serialized event data, same as with WDK.

### 6. Replace the generated Next.js routes with a catch-all

```ts
// app/.well-known/workflow/v1/[...path]/route.ts
import { serve } from "unwdk";
import { functions } from "@/unwdk/client";

const handler = serve({ functions });
export const GET = handler;
export const POST = handler;
export const PUT = handler;
```

### 7. Deploy and verify

- Push to a preview deployment. Existing in-flight runs continue on their original deployment; new runs go through unwdk.
- Check the Vercel Workflow dashboard — unwdk runs render identically to WDK runs, just with the `step//unwdk/module//<id>` prefix on step names.
- Cron triggers: create a Vercel Cron entry pointing at a route that calls `unwdk.start(fn)`. WDK also has no first-class cron wiring, so this pattern carries over unchanged.
- If you see `Step "X" is not registered` at runtime, the var-name-matches-id rule probably failed — switch to `step.run("X", …)`.

## License

MIT
