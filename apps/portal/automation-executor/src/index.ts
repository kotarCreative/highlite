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

import {
  REVIEWED_ISSUE_ACTION,
  REVIEWED_ISSUE_TOOL_TEMPLATE,
  reviewedIssueGrantMatches,
} from '../../convex/lib/reviewedActionPlan';
import { liveFromBroker, modelFromBroker, toolFromBroker } from './broker';
import { codeModeToolFromBroker } from './codemode-broker';
import {
  CODEMODE_LIMITS,
  CODEMODE_RUN_PATH,
  codemodeGrantDigestMatches,
  codemodeGrantSignatureMatches,
  parseCodeModeOutcome,
  parseCodeModeRunInput,
} from './codemode-protocol';
import { approvedAction } from './codemode-actions';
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
import CODEMODE_BUNDLE from './codemode-runtime.txt';
import type {
  ActionStatus,
  BrokerProps,
  CodeModeBrokerProps,
  CodeModeRunInput,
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
const CODEMODE_MODULE = 'codemode.js';
const CODEMODE_ENTRYPOINT = 'ScriptRunner';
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

/** Actions return only a terminal status and a bounded call count. */
function actionStatusResponse(status: ActionStatus, toolCalls: number): Response {
  return new Response(JSON.stringify({ status, toolCalls }), {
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

/**
 * Run one reviewed CodeMode action in a fresh no-egress sandbox.
 *
 * The sandbox gets the approved source, logical tool metadata, and bounded
 * input only. It gets no model selection, provider credential, grant alias,
 * run id, or permit. Every tool call is checked against the grant in host-side
 * broker props. A read action is read-only; the one write action carries the
 * signed destination/text in host props and the bridge replaces its arguments
 * with the canonical issue plan. There is no model operation on this path.
 */
async function executeCodeMode(
  env: ExecutorEnv,
  ctx: ExecutionContext,
  input: CodeModeRunInput,
): Promise<{ status: ActionStatus; toolCalls: number }> {
  const action = approvedAction(input.actionId, input.actionVersion);
  if (!action) return { status: 'failed', toolCalls: 0 };

  const props: CodeModeBrokerProps =
    input.mode === 'write'
      ? {
          runId: input.runId,
          permit: input.permit,
          grant: input.grant,
          write: { destination: input.destination, input: input.input },
        }
      : {
          runId: input.runId,
          permit: input.permit,
          grant: input.grant,
        };

  // Stop before loading a sandbox if activation or the capture grant is gone.
  const live = await liveFromBroker(env, props);
  if (!live.ok) return { status: 'stopped', toolCalls: 0 };

  // A write action exposes only the fixed reviewed template; request-provided
  // descriptions/schemas cannot broaden what the script sees.
  const descriptors =
    input.mode === 'write'
      ? [
          {
            name: REVIEWED_ISSUE_TOOL_TEMPLATE.name,
            description: REVIEWED_ISSUE_TOOL_TEMPLATE.description,
            inputSchema: { ...REVIEWED_ISSUE_TOOL_TEMPLATE.inputSchema } as Record<string, unknown>,
          },
        ]
      : input.grant.tools.map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema,
        }));

  let worker: WorkerStub;
  try {
    const broker = ctx.exports.CodeModeBroker({ props });
    worker = env.LOADER.load({
      compatibilityDate: SANDBOX_COMPATIBILITY_DATE,
      mainModule: CODEMODE_MODULE,
      modules: { [CODEMODE_MODULE]: CODEMODE_BUNDLE },
      env: { BROKER: broker },
      globalOutbound: null,
      limits: {
        cpuMs: CODEMODE_LIMITS.cpuMs,
        subRequests: CODEMODE_LIMITS.subRequests,
      },
    });
  } catch {
    return { status: 'failed', toolCalls: 0 };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const entrypoint = worker.getEntrypoint(CODEMODE_ENTRYPOINT, {
      limits: {
        cpuMs: CODEMODE_LIMITS.cpuMs,
        subRequests: CODEMODE_LIMITS.subRequests,
      },
    });
    const result = await Promise.race([
      entrypoint.run({
        source: action.source,
        tools: descriptors,
        bindings: { input: input.mode === 'write' ? {} : input.input },
        limits: {
          timeoutMs: CODEMODE_LIMITS.timeoutMs,
          maxToolCalls: input.maxToolCalls,
          maxOutputBytes: CODEMODE_LIMITS.maxOutputBytes,
        },
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('action timeout')), CODEMODE_LIMITS.runTimeoutMs);
      }),
    ]);

    const outcome = parseCodeModeOutcome(result);
    if (outcome === null) return { status: 'uncertain', toolCalls: 0 };
    if (outcome.ok) return { status: 'completed', toolCalls: outcome.toolCalls };
    return {
      status: outcome.uncertain ? 'uncertain' : 'failed',
      toolCalls: outcome.toolCalls,
    };
  } catch {
    return { status: 'uncertain', toolCalls: 0 };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export default {
  async fetch(request: Request, env: ExecutorEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === CODEMODE_RUN_PATH) {
      if (request.method !== 'POST') return emptyResponse(405, { allow: 'POST' });

      const key = env.HIGHLITE_AUTOMATION_EXECUTOR_KEY;
      if (!isConfiguredExecutorKey(key)) return emptyResponse(503);
      if (!(await authorized(request.headers.get('authorization'), key))) return emptyResponse(401);
      if (normalizeBrokerUrl(env.HIGHLITE_AUTOMATION_BROKER_URL) === null)
        return emptyResponse(503);
      if (!isJsonRequest(request)) return emptyResponse(415);

      const body = await readBoundedJson(request, CODEMODE_LIMITS.runBodyBytes);
      const input = parseCodeModeRunInput(body);
      if (input === null) return emptyResponse(400);
      if (input.mode === 'write') {
        // The write grant binds the fixed action id/version, destination, and
        // this exact run/permit/input. Changing any field invalidates both tags.
        const signed = await reviewedIssueGrantMatches(
          key,
          {
            runId: input.runId,
            permit: input.permit,
            input: input.input,
            destination: input.destination,
            grant: {
              version: input.grant.version,
              tools: input.grant.tools.map(({ name, alias, readOnly }) => ({
                name,
                alias,
                readOnly,
              })),
            },
          },
          input.grant.digest,
          input.grant.signature,
        );
        if (!signed) return emptyResponse(400);
      } else {
        if (!(await codemodeGrantDigestMatches(input.grant))) return emptyResponse(400);
        if (!(await codemodeGrantSignatureMatches(input.grant, key))) return emptyResponse(400);
      }

      const result = await executeCodeMode(env, ctx, input);
      return actionStatusResponse(result.status, result.toolCalls);
    }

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

/**
 * The only capability an action sandbox can call. It has no model method, no
 * target URL, and no method that accepts a run id, permit, alias, credential,
 * or header map. Read-only, write-once, and call-count checks are repeated here
 * even though the sandbox and the Convex broker also enforce them.
 */
export class CodeModeBroker extends WorkerEntrypoint<ExecutorEnv, CodeModeBrokerProps> {
  private calls = 0;
  private writes = 0;

  async tool(name: unknown, args: unknown): Promise<ToolResult> {
    if (this.calls >= CODEMODE_LIMITS.toolCalls) return { ok: false, uncertain: false };
    if (typeof name !== 'string') return { ok: false, uncertain: false };

    if (this.ctx.props.write) {
      // Exactly one write per run, with no retry after a clean or uncertain
      // failure. The bridge supplies the signed canonical arguments.
      if (this.writes >= 1) return { ok: false, uncertain: false };
      if (name !== REVIEWED_ISSUE_ACTION.tool) return { ok: false, uncertain: false };
      const tool = this.ctx.props.grant.tools.find((entry) => entry.name === name);
      if (!tool || tool.readOnly !== false) return { ok: false, uncertain: false };
      this.calls += 1;
      this.writes += 1;
      return codeModeToolFromBroker(this.env, this.ctx.props, name, args);
    }

    const tool = this.ctx.props.grant.tools.find((entry) => entry.name === name);
    if (!tool || tool.readOnly !== true) return { ok: false, uncertain: false };
    this.calls += 1;
    return codeModeToolFromBroker(this.env, this.ctx.props, name, args);
  }

  async live(): Promise<LiveResult> {
    return liveFromBroker(this.env, this.ctx.props);
  }
}
