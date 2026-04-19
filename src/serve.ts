import { stepEntrypoint, workflowEntrypoint } from "@workflow/core/runtime";
import { buildWorkflowBundle } from "./create-function.js";
import type { UnwdkFunction } from "./types.js";

export interface ServeOptions {
  readonly functions: readonly UnwdkFunction[];
  /**
   * Base path at which the handlers are mounted. Defaults to
   * `/.well-known/workflow/v1`, matching WDK's convention exactly so unwdk
   * and WDK apps look identical at the HTTP surface.
   */
  basePath?: string;
}

/**
 * Web-standard `(req: Request) => Promise<Response>` handler. Routes served
 * (relative to `basePath`, WDK-identical):
 *
 *   POST /step                  → @workflow/core stepEntrypoint
 *   POST /flow                  → @workflow/core workflowEntrypoint
 *   POST /webhook/:token        → webhook resumption (via workflowEntrypoint)
 *
 * unwdk does not add routes of its own — a deployment looks identical to a
 * WDK-compiled deployment to the Vercel Workflow platform.
 */
export function serve(opts: ServeOptions): (req: Request) => Promise<Response> {
  const basePath = (opts.basePath ?? "/.well-known/workflow/v1").replace(/\/$/, "");
  const workflowHandler = workflowEntrypoint(buildWorkflowBundle(opts.functions));
  const stepHandler = stepEntrypoint;

  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const path = url.pathname;

    if (!path.startsWith(basePath)) {
      return new Response("not found", { status: 404 });
    }
    const sub = path.slice(basePath.length) || "/";

    if (sub === "/step" || sub.startsWith("/step/")) return stepHandler(req);
    if (sub === "/flow" || sub.startsWith("/flow/")) return workflowHandler(req);
    if (sub.startsWith("/webhook/")) return workflowHandler(req);

    return new Response("not found", { status: 404 });
  };
}
