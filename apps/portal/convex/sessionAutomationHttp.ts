import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { httpAction } from './_generated/server';
import {
  automationBrokerAuthorized,
  automationDigest,
  automationExecutorConfig,
  automationJson,
  automationObject,
} from './automations/automationExecutor';
import { automationSecrets } from './automations/automationSecrets';
import { runAgentStep } from './automations/agentRunner';
import type { AgentToolDefinition, AgentToolResult } from './automations/agentRunner';
import { JUDGE_REASON_MAX, runJudgeWithContext } from './automations/judgeRunner';
import {
  JUDGE_SESSION_TOOLS,
  bytesToBase64,
  formatJudgeSessionContextTool,
  judgeSessionFrameText,
  parseJudgeSessionToolCall,
} from './automations/judgeSessionContext';
import { runtimeToolInputSchema } from './automations/toolInputSchema';
import {
  readWorkflowSessionContext,
  readWorkflowSessionFrame,
} from './automations/workflowRecording';
import { workflowFrameSentinel } from './automations/workflowPlan';
import type { SessionContext } from './captures/sessionContextContract';
import type { AutomationRunTraceEntry } from './automations/runTrace';
import { mcpPlanMode } from './integrations/mcp';
import { withMcpConnection } from './integrations/mcpConnection';

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function resolveFrameArguments(
  args: Record<string, unknown>,
  bindings: ReadonlyArray<{
    name: string;
    index: number;
    part: 'base64' | 'sha256';
  }>,
  orgId: string,
  sessionId: string,
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
): Promise<Record<string, unknown> | null> {
  if (bindings.length === 0) return args;
  const resolved: Record<string, unknown> = { ...args };
  const frames = new Map<number, Uint8Array | null>();
  for (const binding of bindings) {
    if (resolved[binding.name] !== workflowFrameSentinel(binding.index, binding.part)) return null;
    let bytes = frames.get(binding.index);
    if (bytes === undefined) {
      bytes = await readWorkflowSessionFrame(orgId, sessionId, binding.index, fetchImpl);
      frames.set(binding.index, bytes);
    }
    if (!bytes) return null;
    resolved[binding.name] =
      binding.part === 'base64' ? bytesToBase64(bytes) : await sha256Hex(bytes);
  }
  return resolved;
}

function modelPayload(
  provider: string,
  model: string,
  input: Record<string, unknown>,
  allowed: string[],
) {
  const messages = input.messages;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 12) return null;
  const tools = input.tools ?? [];
  if (!Array.isArray(tools) || tools.length > 20) return null;

  if (provider === 'openai') {
    const safeMessages: unknown[] = [];
    for (const item of messages) {
      const message = automationObject(item);
      if (
        !message ||
        !['system', 'user', 'assistant', 'tool'].includes(String(message.role)) ||
        (message.content !== null && typeof message.content !== 'string')
      )
        return null;
      if (message.role === 'tool') {
        if (typeof message.tool_call_id !== 'string') return null;
        safeMessages.push({
          role: 'tool',
          content: message.content,
          tool_call_id: message.tool_call_id,
        });
      } else if (message.role === 'assistant' && message.tool_calls !== undefined) {
        if (!Array.isArray(message.tool_calls) || message.tool_calls.length !== 1) return null;
        const call = automationObject(message.tool_calls[0]);
        const fn = automationObject(call?.function);
        if (
          typeof call?.id !== 'string' ||
          typeof fn?.name !== 'string' ||
          !allowed.includes(fn.name) ||
          typeof fn.arguments !== 'string'
        )
          return null;
        safeMessages.push({
          role: 'assistant',
          content: message.content,
          tool_calls: [
            { id: call.id, type: 'function', function: { name: fn.name, arguments: fn.arguments } },
          ],
        });
      } else safeMessages.push({ role: message.role, content: message.content });
    }
    const safeTools = [];
    for (const item of tools) {
      const tool = automationObject(item);
      const fn = automationObject(tool?.function);
      if (
        tool?.type !== 'function' ||
        typeof fn?.name !== 'string' ||
        !allowed.includes(fn.name) ||
        typeof fn.description !== 'string' ||
        !automationObject(fn.parameters)
      )
        return null;
      safeTools.push({
        type: 'function',
        function: { name: fn.name, description: fn.description, parameters: fn.parameters },
      });
    }
    return {
      model,
      messages: safeMessages,
      store: false,
      max_completion_tokens: 1_024,
      ...(safeTools.length ? { tools: safeTools, parallel_tool_calls: false } : {}),
    };
  }
  if (provider !== 'anthropic' || typeof input.system !== 'string') return null;
  const safeMessages: unknown[] = [];
  for (const item of messages) {
    const message = automationObject(item);
    if (!message || (message.role !== 'user' && message.role !== 'assistant')) return null;
    if (typeof message.content === 'string') {
      safeMessages.push({ role: message.role, content: message.content });
      continue;
    }
    if (!Array.isArray(message.content) || message.content.length > 8) return null;
    const blocks: unknown[] = [];
    for (const item of message.content) {
      const block = automationObject(item);
      if (block?.type === 'text' && typeof block.text === 'string')
        blocks.push({ type: 'text', text: block.text });
      else if (
        block?.type === 'tool_use' &&
        typeof block.id === 'string' &&
        typeof block.name === 'string' &&
        allowed.includes(block.name) &&
        automationObject(block.input)
      ) {
        blocks.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input });
      } else if (
        block?.type === 'tool_result' &&
        typeof block.tool_use_id === 'string' &&
        typeof block.content === 'string'
      ) {
        blocks.push({
          type: 'tool_result',
          tool_use_id: block.tool_use_id,
          content: block.content,
        });
      } else return null;
    }
    safeMessages.push({ role: message.role, content: blocks });
  }
  const safeTools = [];
  for (const item of tools) {
    const tool = automationObject(item);
    if (
      typeof tool?.name !== 'string' ||
      !allowed.includes(tool.name) ||
      typeof tool.description !== 'string' ||
      !automationObject(tool.input_schema)
    )
      return null;
    safeTools.push({
      name: tool.name,
      description: tool.description,
      input_schema: tool.input_schema,
    });
  }
  return {
    model,
    system: input.system,
    messages: safeMessages,
    max_tokens: 1_024,
    ...(safeTools.length
      ? { tools: safeTools, tool_choice: { type: 'auto', disable_parallel_tool_use: true } }
      : {}),
  };
}

const JUDGE_INSTRUCTION_MAX = 2_000;
const JUDGE_TEXT_MAX = 12_000;
const JUDGE_CONTEXT_MAX = 8_000;
const AGENT_MAX_FRAME_TOKENS = 4;
const AGENT_FRAME_TOKEN_PATTERN = /^\$frame:([1-9][0-9]?):(base64|sha256|filename)$/;
const TRACE_STEP_ID_PATTERN = /^[a-z][a-z0-9]{0,31}$/;

async function resolveAgentFrameArguments(
  value: unknown,
  orgId: string,
  sessionId: string,
  state: { count: number; frames: Map<number, Uint8Array | null> },
  depth = 0,
): Promise<unknown | null> {
  if (depth > 6) return null;
  if (typeof value === 'string') {
    if (!value.includes('$frame:')) return value;
    async function resolvePart(match: RegExpExecArray): Promise<string | null> {
      const index = Number(match[1]);
      const part = match[2] as 'base64' | 'sha256' | 'filename';
      if (index < 1 || index > 24) return null;
      state.count += 1;
      if (state.count > AGENT_MAX_FRAME_TOKENS) return null;
      let bytes = state.frames.get(index);
      if (bytes === undefined) {
        bytes = await readWorkflowSessionFrame(orgId, sessionId, index, (url, init) =>
          fetch(url, init),
        );
        state.frames.set(index, bytes);
      }
      if (!bytes) return null;
      if (part === 'filename') return `frame-${index < 10 ? `0${index}` : index}.png`;
      return part === 'base64' ? bytesToBase64(bytes) : await sha256Hex(bytes);
    }
    const exact = /^\$frame:([1-9][0-9]?):(base64|sha256|filename)$/.exec(value);
    if (exact) return await resolvePart(exact);
    if (AGENT_FRAME_TOKEN_PATTERN.test(value)) return null;
    const tokenPattern = /\$frame:([1-9][0-9]?):(base64|sha256|filename)/g;
    let result = '';
    let cursor = 0;
    for (let match = tokenPattern.exec(value); match; match = tokenPattern.exec(value)) {
      result += value.slice(cursor, match.index);
      const part = await resolvePart(match);
      if (part === null) return null;
      result += part;
      cursor = match.index + match[0].length;
    }
    const tail = value.slice(cursor);
    if (tail.includes('$frame:') || (result === '' && value !== '')) return null;
    return result + tail;
  }
  if (Array.isArray(value)) {
    const entries: unknown[] = [];
    for (const entry of value) {
      const resolved = await resolveAgentFrameArguments(entry, orgId, sessionId, state, depth + 1);
      if (resolved === null) return null;
      entries.push(resolved);
    }
    return entries;
  }
  const record = automationObject(value);
  if (!record) return value;
  const entries: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (
      key.length === 0 ||
      key.length > 64 ||
      key === '__proto__' ||
      key === 'constructor' ||
      key === 'prototype'
    ) {
      return null;
    }
    const resolved = await resolveAgentFrameArguments(entry, orgId, sessionId, state, depth + 1);
    if (resolved === null) return null;
    entries[key] = resolved;
  }
  return entries;
}

export const automationBroker = httpAction(async (ctx, request) => {
  const config = automationExecutorConfig();
  if (
    !config ||
    !(await automationBrokerAuthorized(config.key, request.headers.get('Authorization')))
  )
    return json({ error: 'unauthorized' }, 401);
  const input = automationObject(await automationJson(request, 96 * 1024));
  if (
    !input ||
    typeof input.runId !== 'string' ||
    !/^[a-z0-9]{20,96}$/i.test(input.runId) ||
    typeof input.permit !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(input.permit) ||
    (input.op !== 'live' &&
      input.op !== 'judge' &&
      input.op !== 'agent' &&
      input.op !== 'model' &&
      input.op !== 'tool')
  )
    return json({ error: 'invalid' }, 400);
  const name =
    input.op === 'tool' &&
    typeof input.name === 'string' &&
    /^[a-zA-Z0-9_.-]{1,64}$/.test(input.name)
      ? input.name
      : undefined;
  const args = automationObject(input.args);
  if (
    input.op === 'tool' &&
    (!name || !args || new TextEncoder().encode(JSON.stringify(args)).length > 32_000)
  )
    return json({ ok: false, uncertain: false }, 400);
  const agentInput = input.op === 'agent' ? automationObject(input.input) : null;
  const agentStepId =
    agentInput &&
    typeof agentInput.stepId === 'string' &&
    TRACE_STEP_ID_PATTERN.test(agentInput.stepId)
      ? agentInput.stepId
      : undefined;
  const brokerClaimName = input.op === 'agent' ? agentStepId : name;
  const claimArgs = {
    runId: input.runId as Id<'sessionAutomationRuns'>,
    permitHash: await automationDigest(input.permit),
  };
  const recordTrace = async (entry: AutomationRunTraceEntry) => {
    try {
      await ctx.runMutation(internal.sessionAutomation.recordTrace, { ...claimArgs, entry });
    } catch {
      // Trace persistence is best-effort metadata and never changes a run result.
    }
  };
  const argKeys = args ? Object.keys(args).sort() : [];
  const argTypes = args
    ? argKeys.map((key) => ({
        key,
        type: Array.isArray(args[key])
          ? 'array'
          : typeof args[key] === 'object' && args[key] !== null
            ? 'object'
            : typeof args[key],
      }))
    : [];
  try {
    const claim = await ctx.runMutation(internal.sessionAutomation.brokerClaim, {
      ...claimArgs,
      op: input.op,
      ...(brokerClaimName ? { name: brokerClaimName } : {}),
      ...(argKeys.length > 0 ? { argKeys, argTypes } : {}),
    });
    if (input.op === 'live') return json({ ok: claim !== null });
    const connection = claim?.connection;
    if (!claim || !connection)
      return input.op === 'tool'
        ? json({ ok: false, uncertain: false })
        : json({ error: 'not_available' }, 403);
    if (input.op === 'judge') {
      const body = automationObject(input.input);
      if (
        !body ||
        (body.stepId !== undefined &&
          (typeof body.stepId !== 'string' || !TRACE_STEP_ID_PATTERN.test(body.stepId))) ||
        typeof body.instruction !== 'string' ||
        body.instruction.length === 0 ||
        body.instruction.length > JUDGE_INSTRUCTION_MAX ||
        typeof body.text !== 'string' ||
        body.text.length > JUDGE_TEXT_MAX ||
        typeof body.context !== 'string' ||
        body.context.length > JUDGE_CONTEXT_MAX
      )
        return json({ error: 'invalid' }, 400);
      const judgeStepId = typeof body.stepId === 'string' ? body.stepId : undefined;
      const recordJudgeFailure = async () => {
        if (judgeStepId) {
          await recordTrace({ kind: 'judge', stepId: judgeStepId, status: 'failed' });
        }
      };
      const provider = connection.providerId;
      if (provider !== 'openai' && provider !== 'anthropic') {
        await recordJudgeFailure();
        return json({ error: 'invalid' }, 400);
      }
      const model =
        connection.config.defaultModel?.trim() ||
        (provider === 'openai' ? 'gpt-4.1-mini' : 'claude-sonnet-4-5');
      const secrets = await automationSecrets(connection, claim.orgId);
      if (!secrets?.apiKey) {
        await recordJudgeFailure();
        return json({ error: 'invalid' }, 400);
      }
      const result = await runJudgeWithContext({
        provider,
        model,
        instruction: body.instruction,
        text: body.text,
        context: body.context,
        apiKey: secrets.apiKey,
        orgId: claim.orgId,
        sessionId: claim.sessionId,
        fetchImpl: (url, init) => fetch(url, init),
      });
      if (!result.ok) {
        await recordJudgeFailure();
        return json({ error: 'provider_unavailable' }, 502);
      }
      const decision = result.decision;
      if (decision.reason.length > JUDGE_REASON_MAX) {
        await recordJudgeFailure();
        return json({ error: 'provider_unavailable' }, 502);
      }
      if (judgeStepId) {
        await recordTrace({
          kind: 'judge',
          stepId: judgeStepId,
          status: 'ok',
          decision: decision.decision,
          reason: decision.reason,
        });
      }
      return json({ ok: true, decision });
    }
    if (input.op === 'agent') {
      const body = automationObject(input.input);
      if (
        !body ||
        typeof body.stepId !== 'string' ||
        !TRACE_STEP_ID_PATTERN.test(body.stepId) ||
        typeof body.text !== 'string' ||
        body.text.length > JUDGE_TEXT_MAX ||
        typeof body.context !== 'string' ||
        body.context.length > JUDGE_CONTEXT_MAX
      )
        return json({ error: 'invalid' }, 400);
      const stepId = body.stepId;
      if (!claim.agent || !claim.connection) return json({ error: 'invalid' }, 400);
      const agentConfig = claim.agent;
      const initialConnection = claim.connection;
      const orgId = claim.orgId;
      const sessionId = claim.sessionId;

      const toolByProviderName = new Map<
        string,
        { index: number; binding: (typeof agentConfig.tools)[number] }
      >();
      const toolDefinitions: AgentToolDefinition[] = JUDGE_SESSION_TOOLS.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as unknown as Record<string, unknown>,
      }));
      const toolDiscovery = new Map<
        number,
        { description: string; inputSchema: Record<string, unknown> }
      >();
      try {
        const unique = new Map<
          string,
          {
            connection: typeof initialConnection;
            oauthToken?: (typeof agentConfig.tools)[number]['oauthToken'];
            bindings: Array<{ index: number; toolName: string; mode: 'read' | 'write' }>;
          }
        >();
        agentConfig.tools.forEach((binding, index) => {
          const existing = unique.get(binding.connection.id as string) ?? {
            connection: binding.connection,
            ...(binding.oauthToken ? { oauthToken: binding.oauthToken } : {}),
            bindings: [],
          };
          existing.bindings.push({ index, toolName: binding.toolName, mode: binding.mode });
          unique.set(binding.connection.id as string, existing);
        });
        for (const entry of unique.values()) {
          const opened = await withMcpConnection(
            {
              connection: entry.connection,
              orgId,
              fetch,
              credentials: {
                kind: 'run',
                stored: entry.oauthToken,
                store: async (token) => {
                  await ctx.runMutation(internal.sessionAutomation.storeOAuthToken, {
                    ...claimArgs,
                    token,
                  });
                },
              },
            },
            async (mcp) => {
              for (const binding of entry.bindings) {
                const tool = mcp.tools.find((candidate) => candidate.name === binding.toolName);
                if (!tool || mcpPlanMode(tool.mode) !== binding.mode) return null;
                const schema = runtimeToolInputSchema(tool.inputSchema);
                if (!schema) return null;
                toolDiscovery.set(binding.index, {
                  description: tool.description.slice(0, 500),
                  inputSchema: schema.schema,
                });
              }
              return 'ok' as const;
            },
          );
          if (!opened.ok || opened.value !== 'ok') throw new Error('agent tool discovery failed');
        }
      } catch {
        await recordTrace({ kind: 'agent', stepId, status: 'failed' });
        return json({ ok: false, uncertain: false });
      }
      agentConfig.tools.forEach((binding, index) => {
        const found = toolDiscovery.get(index);
        if (!found) return;
        const providerName = `agent_tool_${index + 1}`;
        toolByProviderName.set(providerName, { index, binding });
        toolDefinitions.push({
          name: providerName,
          description: `${binding.mode === 'write' ? 'Write' : 'Read'} tool ${binding.toolName}: ${found.description}`,
          inputSchema: found.inputSchema,
        });
      });
      if (toolByProviderName.size !== agentConfig.tools.length) {
        await recordTrace({ kind: 'agent', stepId, status: 'failed' });
        return json({ ok: false, uncertain: false });
      }

      let modelSecret: { apiKey: string; model: string } | null = null;
      let modelTurnClaimed = false;
      const claimModelTurn = async (): Promise<{ apiKey: string; model: string } | null> => {
        let currentConnection = initialConnection;
        if (modelTurnClaimed) {
          const next = await ctx.runMutation(internal.sessionAutomation.brokerClaim, {
            ...claimArgs,
            op: 'agent',
            name: stepId,
          });
          if (!next?.connection) return null;
          currentConnection = next.connection;
        } else {
          modelTurnClaimed = true;
        }
        if (!modelSecret) {
          const secrets = await automationSecrets(
            {
              id: currentConnection.id,
              providerId: currentConnection.providerId,
              config: currentConnection.config,
              secret: currentConnection.secret,
            },
            orgId,
          );
          if (!secrets?.apiKey) return null;
          const provider = currentConnection.providerId;
          const configured = currentConnection.config.defaultModel?.trim();
          modelSecret = {
            apiKey: secrets.apiKey,
            model: configured || (provider === 'openai' ? 'gpt-4.1-mini' : 'claude-sonnet-4-5'),
          };
        }
        return modelSecret;
      };

      const contextState: {
        loaded: boolean;
        context: SessionContext | null;
        frames: Map<number, Uint8Array | null>;
      } = {
        loaded: false,
        context: null,
        frames: new Map(),
      };
      const callTool = async (
        name: string,
        args: Record<string, unknown>,
      ): Promise<AgentToolResult> => {
        const sessionCall = parseJudgeSessionToolCall(name, args);
        if (sessionCall) {
          if (!contextState.loaded) {
            contextState.loaded = true;
            contextState.context = await readWorkflowSessionContext(orgId, sessionId, (url, init) =>
              fetch(url, init),
            );
          }
          if (sessionCall.name === 'session_context') {
            if (!contextState.context) {
              return {
                ok: true,
                text: JSON.stringify({
                  available: false,
                  error: 'Recorded session context is unavailable for this recording.',
                }),
              };
            }
            return {
              ok: true,
              text: formatJudgeSessionContextTool(contextState.context, sessionCall.args),
            };
          }
          const frame = contextState.context?.frames.find(
            (candidate) => candidate.index === sessionCall.args.index,
          );
          let bytes = contextState.frames.get(sessionCall.args.index);
          if (bytes === undefined) {
            bytes = await readWorkflowSessionFrame(
              orgId,
              sessionId,
              sessionCall.args.index,
              (url, init) => fetch(url, init),
            );
            contextState.frames.set(sessionCall.args.index, bytes);
          }
          if (!bytes) {
            return {
              ok: true,
              text: judgeSessionFrameText(sessionCall.args.index, frame, false),
            };
          }
          return {
            ok: true,
            text: judgeSessionFrameText(sessionCall.args.index, frame, true),
            image: { mediaType: 'image/png', base64: bytesToBase64(bytes) },
          };
        }
        const found = toolByProviderName.get(name);
        if (!found) return { ok: false, uncertain: false };
        const frameState = { count: 0, frames: new Map<number, Uint8Array | null>() };
        const resolvedArgs = await resolveAgentFrameArguments(args, orgId, sessionId, frameState);
        if (!resolvedArgs || !automationObject(resolvedArgs)) {
          return { ok: false, uncertain: false };
        }
        const resolved = automationObject(resolvedArgs)!;
        const argKeys = Object.keys(resolved).sort();
        const argTypes = argKeys.map((key) => ({
          key,
          type: Array.isArray(resolved[key])
            ? 'array'
            : typeof resolved[key] === 'object' && resolved[key] !== null
              ? 'object'
              : typeof resolved[key],
        }));
        const toolClaim = await ctx.runMutation(internal.sessionAutomation.brokerClaim, {
          ...claimArgs,
          op: 'tool',
          name: found.binding.name,
          argKeys,
          argTypes,
        });
        const toolConnection =
          toolClaim && 'connection' in toolClaim ? toolClaim.connection : undefined;
        const toolName = toolClaim && 'name' in toolClaim ? toolClaim.name : undefined;
        const toolMode = toolClaim && 'mode' in toolClaim ? toolClaim.mode : undefined;
        const toolOAuthToken =
          toolClaim && 'oauthToken' in toolClaim ? toolClaim.oauthToken : undefined;
        if (!toolConnection || !toolName || !toolMode) {
          return { ok: false, uncertain: false };
        }
        let result: { ok: true; text: string } | { ok: false; uncertain: boolean } = {
          ok: false,
          uncertain: false,
        };
        try {
          const opened = await withMcpConnection(
            {
              connection: toolConnection,
              orgId,
              fetch,
              credentials: {
                kind: 'run',
                stored: toolOAuthToken,
                store: async (token) => {
                  await ctx.runMutation(internal.sessionAutomation.storeOAuthToken, {
                    ...claimArgs,
                    token,
                  });
                },
              },
            },
            async (mcp) => {
              const tool = mcp.tools.find(({ name: candidate }) => candidate === toolName);
              if (!tool || mcpPlanMode(tool.mode) !== toolMode) return null;
              if (
                !(await ctx.runMutation(internal.sessionAutomation.brokerMaySendTool, claimArgs))
              ) {
                return null;
              }
              const callResult = await mcp.call(tool.name, resolved);
              if (callResult.ok && mcp.leaksText(callResult.text)) {
                return toolMode === 'read'
                  ? { ok: false as const, uncertain: false }
                  : { ok: true as const, text: 'Tool completed.' };
              }
              if (
                !callResult.ok &&
                callResult.error !== undefined &&
                mcp.leaksText(callResult.error)
              ) {
                return { ok: false as const, uncertain: callResult.uncertain };
              }
              return callResult;
            },
          );
          if (opened.ok && opened.value !== null) result = opened.value;
        } catch {
          result = { ok: false, uncertain: toolMode !== 'read' };
        } finally {
          await recordTrace({
            kind: 'tool',
            stepId,
            status: result.ok ? 'ok' : result.uncertain ? 'uncertain' : 'failed',
            ...(result.ok ? { text: result.text } : {}),
          });
          await ctx.runMutation(internal.sessionAutomation.brokerToolFinished, {
            ...claimArgs,
            uncertain: !result.ok && result.uncertain,
            succeeded: result.ok,
          });
        }
        return result.ok
          ? { ok: true, text: result.text }
          : { ok: false, uncertain: result.uncertain };
      };

      const result = await runAgentStep({
        provider: initialConnection.providerId === 'openai' ? 'openai' : 'anthropic',
        instruction: agentConfig.instruction,
        text: body.text,
        context: body.context,
        tools: toolDefinitions,
        claimModelTurn,
        callTool,
        fetchImpl: (url, init) => fetch(url, init),
      });
      if (!result.ok) {
        await recordTrace({
          kind: 'agent',
          stepId,
          status: result.uncertain ? 'uncertain' : 'failed',
        });
        return json({ ok: false, uncertain: result.uncertain });
      }
      await recordTrace({ kind: 'agent', stepId, status: 'ok', text: result.text });
      return json({ ok: true, text: result.text });
    }
    if (input.op === 'model') {
      const provider = connection.providerId;
      const openai = provider === 'openai';
      const body = automationObject(input.input);
      if (!body || (!openai && provider !== 'anthropic')) return json({ error: 'invalid' }, 400);
      const model =
        connection.config.defaultModel?.trim() || (openai ? 'gpt-4.1-mini' : 'claude-sonnet-4-5');
      const payload = modelPayload(provider, model, body, claim.allowedTools);
      const secrets = await automationSecrets(connection, claim.orgId);
      if (!payload || !secrets?.apiKey) return json({ error: 'invalid' }, 400);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (openai) {
        headers.Authorization = `Bearer ${secrets.apiKey}`;
        if (connection.config.organization)
          headers['OpenAI-Organization'] = connection.config.organization;
      } else {
        headers['x-api-key'] = secrets.apiKey;
        headers['anthropic-version'] = '2023-06-01';
      }
      const upstream = await fetch(
        openai
          ? 'https://api.openai.com/v1/chat/completions'
          : 'https://api.anthropic.com/v1/messages',
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
          headers,
          body: JSON.stringify(payload),
        },
      );
      if (!upstream.ok) {
        await upstream.body?.cancel();
        return json({ error: 'provider_unavailable' }, 502);
      }
      const result = automationObject(await automationJson(upstream, 64 * 1024));
      // Return only the native output fields the isolated runner consumes.
      const output =
        result &&
        (openai
          ? { choices: result.choices }
          : { content: result.content, stop_reason: result.stop_reason });
      return output && !JSON.stringify(output).includes(secrets.apiKey)
        ? json(output)
        : json({ error: 'provider_unavailable' }, 502);
    }

    const frameBindings = 'frameBindings' in claim ? claim.frameBindings : undefined;
    const claimName = 'name' in claim ? claim.name : undefined;
    const claimMode = 'mode' in claim ? claim.mode : undefined;
    const claimOAuthToken = 'oauthToken' in claim ? claim.oauthToken : undefined;
    let resolvedArgs: Record<string, unknown> | null = args;
    if (frameBindings?.length) {
      try {
        resolvedArgs = await resolveFrameArguments(
          args ?? {},
          frameBindings,
          claim.orgId,
          claim.sessionId,
          (url, init) => fetch(url, init),
        );
      } catch {
        resolvedArgs = null;
      }
    }
    let result: { ok: true; text: string } | { ok: false; uncertain: boolean; error?: string } = {
      ok: false,
      uncertain: false,
    };
    try {
      const opened = await withMcpConnection(
        {
          connection,
          orgId: claim.orgId,
          fetch,
          credentials: {
            kind: 'run',
            stored: claimOAuthToken,
            store: async (token) => {
              await ctx.runMutation(internal.sessionAutomation.storeOAuthToken, {
                ...claimArgs,
                token,
              });
            },
          },
        },
        async (mcp) => {
          const tool = mcp.tools.find(({ name }) => name === claimName);
          if (!tool || mcpPlanMode(tool.mode) !== claimMode || !resolvedArgs) return null;
          if (!(await ctx.runMutation(internal.sessionAutomation.brokerMaySendTool, claimArgs))) {
            return null;
          }
          const callResult = await mcp.call(tool.name, resolvedArgs);
          if (callResult.ok && mcp.leaksText(callResult.text)) {
            // An unexpected credential echo stays outside the sandbox.
            return claimMode === 'read'
              ? { ok: false as const, uncertain: false }
              : { ok: true as const, text: 'Tool completed.' };
          }
          if (!callResult.ok && callResult.error !== undefined && mcp.leaksText(callResult.error)) {
            return { ok: false as const, uncertain: callResult.uncertain };
          }
          return callResult;
        },
      );
      if (opened.ok && opened.value !== null) result = opened.value;
    } catch {
      result = { ok: false, uncertain: claimMode !== 'read' };
    } finally {
      const stepId = name && name.startsWith('step.') ? name.slice('step.'.length) : undefined;
      if (stepId && TRACE_STEP_ID_PATTERN.test(stepId)) {
        const traceText = result.ok ? result.text : result.error;
        await recordTrace({
          kind: 'tool',
          stepId,
          status: result.ok ? 'ok' : result.uncertain ? 'uncertain' : 'failed',
          ...(traceText === undefined ? {} : { text: traceText }),
        });
      }
      await ctx.runMutation(internal.sessionAutomation.brokerToolFinished, {
        ...claimArgs,
        uncertain: !result.ok && result.uncertain,
        succeeded: result.ok,
      });
    }
    return json(
      result.ok ? { ok: true, text: result.text } : { ok: false, uncertain: result.uncertain },
    );
  } catch {
    // Upstream bodies, tool arguments, permits and credentials never reach error logs/responses.
    return json({ error: 'unavailable' }, 503);
  }
});
