/**
 * Isolated automation executor.
 *
 * `POST /run` is a bearer-authenticated, server-to-server dispatch from the
 * operator's Convex action. Each request loads a fresh, reviewed sandbox bundle
 * with `globalOutbound: null`; the sandbox receives only a credential-free
 * broker capability whose props carry the run id and permit. The executor key
 * and the exact broker URL stay in the host environment and are never passed
 * into the child.
 *
 * The response is only `{ status }`. No provider output, prompt, recording
 * text, permit, or error detail is returned.
 */

import { WorkerEntrypoint } from 'cloudflare:workers';

import { liveFromBroker, modelFromBroker, toolFromBroker } from './broker';
import {
  LIMITS,
  authorized,
  isConfiguredExecutorKey,
  normalizeBrokerUrl,
  parseRunInput,
  readBoundedJson,
  sanitizeModelBody,
  toRunStatus,
} from './protocol';
import { SANDBOX_BUNDLE } from './sandbox-bundle';
import type {
  BrokerProps,
  ExecutorEnv,
  ExecutionContext,
  LiveResult,
  ModelBindingResult,
  RunInput,
  RunStatus,
  ToolResult,
  WorkerStub,
} from './types';

const SANDBOX_MODULE = 'sandbox.js';
const SANDBOX_ENTRYPOINT = 'Sandbox';
const SANDBOX_COMPATIBILITY_DATE = '2026-11-25';

function noStore(headers: Record<string, string> = {}): Record<string, string> {
  return {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  };
}

function emptyResponse(status: number, headers?: Record<string, string>): Response {
  return new Response(null, { status, headers: noStore(headers) });
}

function statusResponse(status: RunStatus): Response {
  return new Response(JSON.stringify({ status }), {
    status: 200,
    headers: noStore({ 'content-type': 'application/json' }),
  });
}

function isJsonRequest(request: Request): boolean {
  const contentType = request.headers.get('content-type');
  return (
    typeof contentType === 'string' &&
    contentType.split(';')[0]!.trim().toLowerCase() === 'application/json'
  );
}

/**
 * Load a fresh sandbox and run exactly one model session. A load failure cannot
 * have side effects and is `failed`; any later throw, timeout, or malformed
 * result is `uncertain` so the caller never retries automatically.
 */
async function execute(
  env: ExecutorEnv,
  ctx: ExecutionContext,
  input: RunInput,
): Promise<RunStatus> {
  let worker: WorkerStub;
  try {
    const broker = ctx.exports.AutomationBroker({
      props: { runId: input.runId, permit: input.permit },
    });
    worker = env.LOADER.load({
      compatibilityDate: SANDBOX_COMPATIBILITY_DATE,
      mainModule: SANDBOX_MODULE,
      modules: { [SANDBOX_MODULE]: SANDBOX_BUNDLE },
      env: { BROKER: broker },
      globalOutbound: null,
      limits: {
        cpuMs: LIMITS.sandboxCpuMs,
        subRequests: LIMITS.sandboxSubRequests,
      },
    });
  } catch {
    return 'failed';
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const entrypoint = worker.getEntrypoint(SANDBOX_ENTRYPOINT, {
      limits: {
        cpuMs: LIMITS.sandboxCpuMs,
        subRequests: LIMITS.sandboxSubRequests,
      },
    });
    const result = await Promise.race([
      entrypoint.run({
        model: input.model,
        prompt: input.prompt,
        recordingText: input.recordingText,
        tools: input.tools,
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('run timeout')), LIMITS.runTimeoutMs);
      }),
    ]);
    return toRunStatus(result);
  } catch {
    return 'uncertain';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export default {
  async fetch(request: Request, env: ExecutorEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/run') return emptyResponse(404);
    if (request.method !== 'POST') return emptyResponse(405, { allow: 'POST' });

    const key = env.HIGHLITE_AUTOMATION_EXECUTOR_KEY;
    if (!isConfiguredExecutorKey(key)) return emptyResponse(503);
    if (!(await authorized(request.headers.get('authorization'), key))) return emptyResponse(401);
    if (normalizeBrokerUrl(env.HIGHLITE_AUTOMATION_BROKER_URL) === null) return emptyResponse(503);
    if (!isJsonRequest(request)) return emptyResponse(415);

    const body = await readBoundedJson(request, LIMITS.runBodyBytes);
    const input = parseRunInput(body);
    if (input === null) return emptyResponse(400);

    return statusResponse(await execute(env, ctx, input));
  },
};

/**
 * The only capability the sandbox can call. The methods are intentionally
 * narrow: no generic RPC, no target URL, and no method that accepts a run id,
 * permit, credential, or header map.
 */
export class AutomationBroker extends WorkerEntrypoint<ExecutorEnv, BrokerProps> {
  async model(input: Record<string, unknown>): Promise<ModelBindingResult> {
    const body = sanitizeModelBody(input);
    if (body === null) return { ok: false };
    return modelFromBroker(this.env, this.ctx.props, body);
  }

  async tool(name: unknown, args: unknown): Promise<ToolResult> {
    return toolFromBroker(this.env, this.ctx.props, name, args);
  }

  async live(): Promise<LiveResult> {
    return liveFromBroker(this.env, this.ctx.props);
  }
}
