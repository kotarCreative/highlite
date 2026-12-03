/**
 * Minimal ambient declarations for the Worker runtime pieces this deployment
 * uses. Wrangler owns the real runtime at execution time; the repository does
 * not vendor `@cloudflare/workers-types`, so this file keeps `tsc --noEmit`
 * honest without pulling a second global type surface into the portal project.
 */
declare module 'cloudflare:workers' {
  export class WorkerEntrypoint<Env = unknown, Props = unknown> {
    readonly env: Env;
    readonly ctx: {
      readonly props: Props;
      waitUntil(promise: Promise<unknown>): void;
      passThroughOnException(): void;
    };
  }
}
