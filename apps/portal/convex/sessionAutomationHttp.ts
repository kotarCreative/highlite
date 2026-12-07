import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { httpAction } from './_generated/server';
import {
  automationBrokerAuthorized,
  automationDigest,
  automationExecutorConfig,
  automationJson,
  automationObject,
} from './lib/automationExecutor';
import { MCP_OAUTH_PROVIDER_ID, openMcpForAutomation } from './lib/mcp';
import { mintMcpOAuthToken } from './lib/mcpOAuth';
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
  integrationSecretAad,
  loadIntegrationSecretKey,
} from './lib/integrationSecrets';
import { automationSecrets } from './sessionAutomationAction';

function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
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
    (input.op !== 'live' && input.op !== 'model' && input.op !== 'tool')
  )
    return json({ error: 'invalid' }, 400);
  const name =
    input.op === 'tool' &&
    typeof input.name === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(input.name)
      ? input.name
      : undefined;
  const args = automationObject(input.args);
  if (
    input.op === 'tool' &&
    (!name || !args || new TextEncoder().encode(JSON.stringify(args)).length > 8_192)
  )
    return json({ ok: false, uncertain: false }, 400);
  const claimArgs = {
    runId: input.runId as Id<'sessionAutomationRuns'>,
    permitHash: await automationDigest(input.permit),
  };
  const argKeys = args ? Object.keys(args).sort() : [];
  const reviewedArgs =
    args &&
    argKeys.length === 3 &&
    argKeys[0] === 'body' &&
    argKeys[1] === 'destination' &&
    argKeys[2] === 'title' &&
    typeof args.body === 'string' &&
    typeof args.destination === 'string' &&
    typeof args.title === 'string'
      ? { body: args.body, destination: args.destination, title: args.title }
      : undefined;
  try {
    const claim = await ctx.runMutation(internal.sessionAutomation.brokerClaim, {
      ...claimArgs,
      op: input.op,
      ...(name ? { name } : {}),
      ...(typeof args?.destination === 'string' ? { destination: args.destination } : {}),
      ...(argKeys.length > 0 ? { argKeys } : {}),
      ...(reviewedArgs ? { reviewedArgs } : {}),
    });
    if (input.op === 'live') return json({ ok: claim !== null });
    const connection = claim?.connection;
    if (!claim || !connection)
      return input.op === 'tool'
        ? json({ ok: false, uncertain: false })
        : json({ error: 'not_available' }, 403);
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

    let result: { ok: true; text: string } | { ok: false; uncertain: boolean } = {
      ok: false,
      uncertain: false,
    };
    try {
      const secrets = await automationSecrets(connection, claim.orgId);
      let accessToken: string | undefined;
      let ready = secrets !== null;

      if (ready && connection.providerId === MCP_OAUTH_PROVIDER_ID) {
        const key = await loadIntegrationSecretKey();
        if (claim.oauthToken && key && claim.oauthToken.expiresAt > Date.now() + 5_000) {
          try {
            accessToken = await decryptIntegrationSecret(
              key,
              claim.oauthToken,
              integrationSecretAad(connection.providerId, claim.orgId),
            );
          } catch {
            accessToken = undefined;
          }
        }
        if (!accessToken) {
          const minted = await mintMcpOAuthToken({
            config: connection.config,
            secrets: secrets ?? {},
            fetch,
          });
          if (!minted.ok || !key) {
            ready = false;
          } else {
            accessToken = minted.token;
            const encrypted = await encryptIntegrationSecret(
              key,
              minted.token,
              integrationSecretAad(connection.providerId, claim.orgId),
            );
            await ctx.runMutation(internal.sessionAutomation.storeOAuthToken, {
              ...claimArgs,
              token: {
                connectionId: connection.id,
                keyVersion: encrypted.keyVersion,
                iv: encrypted.iv,
                ciphertext: encrypted.ciphertext,
                expiresAt: minted.expiresAt,
              },
            });
          }
        }
      }

      if (ready && secrets) {
        const mcp = await openMcpForAutomation({
          providerId: connection.providerId,
          config: connection.config,
          secrets,
          fetch,
          ...(accessToken ? { accessToken } : {}),
        });
        if (mcp) {
          try {
            const tool = mcp.tools.find(({ name }) => name === claim.name);
            if (
              tool &&
              tool.mode === claim.mode &&
              args &&
              (await ctx.runMutation(internal.sessionAutomation.brokerMaySendTool, claimArgs))
            ) {
              result = await mcp.call(tool.name, args);
              if (
                result.ok &&
                (Object.values(secrets).some(
                  (secret) => secret && result.ok && result.text.includes(secret),
                ) ||
                  (accessToken && result.text.includes(accessToken)))
              ) {
                // An unexpected credential echo stays outside the sandbox.
                result =
                  claim.mode === 'read'
                    ? { ok: false, uncertain: false }
                    : { ok: true, text: 'Tool completed.' };
              }
            }
          } finally {
            await mcp.close?.();
          }
        }
      }
    } catch {
      result = { ok: false, uncertain: claim.mode !== 'read' };
    } finally {
      await ctx.runMutation(internal.sessionAutomation.brokerToolFinished, {
        ...claimArgs,
        uncertain: !result.ok && result.uncertain,
        succeeded: result.ok,
      });
    }
    return json(result);
  } catch {
    // Upstream bodies, tool arguments, permits and credentials never reach error logs/responses.
    return json({ error: 'unavailable' }, 503);
  }
});
