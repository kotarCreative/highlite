import { convexTest } from 'convex-test';
import type { UserIdentity } from 'convex/server';
import type { GenericId as Id } from 'convex/values';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { api, components, internal } from './_generated/api';
import betterAuthSchema from './betterAuth/schema';
import schema from './schema';
import {
  AUTOMATION_BROKER_PATH,
  automationDigest,
  toolAlias,
} from './automations/automationExecutor';
import {
  INTEGRATION_SECRET_KEY_ENV,
  encryptIntegrationSecret,
  integrationSecretAad,
  loadIntegrationSecretKey,
} from './integrations/integrationSecrets';
import { MCP_CUSTOM_PROVIDER_ID, MCP_OAUTH_PROVIDER_ID, MCP_SERVERS_ENV } from './integrations/mcp';
import { automationActionsUrl } from './sessionAutomationAction';
import { enqueueSessionAutomation } from './automations/sessionAutomation';
import { buildWorkflowPlan } from './automations/workflowPlan';
import type { WorkflowPlan } from './automations/workflowPlan';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);

const ISSUER = 'https://convex.test';
const MODEL_KEY = 'sk-model-key-that-must-never-leak';
const MCP_TOKEN = 'mcp-token-that-must-never-leak';
const EXECUTOR_KEY = 'E'.repeat(43);
const EXECUTOR_URL = 'http://127.0.0.1:8791/run';
const ARTIFACT_ORIGIN = 'http://127.0.0.1:8792';
const ARTIFACT_TOKEN = 'artifact_token_0123456789abcdefghijklmnopqrstuvwxyz';
const PROCESSOR_TOKEN = 'processor_token_0123456789abcdefghijklmnopqrstuv';
const SIGNING_SECRET = 'capture_signing_secret_0123456789abcdefghijklmnopqrstuvwxyz';
const MCP_URL = 'https://service.example.test/mcp';
const PROVIDER = 'mcp_service';
const ALLOWLIST = [
  {
    id: 'service',
    label: 'Service',
    url: MCP_URL,
    tools: [
      { name: 'lookup', mode: 'read' },
      { name: 'create_note', mode: 'automatic' },
    ],
  },
] as const;

const LOOKUP_ALIAS = toolAlias(0, 'lookup');
const CREATE_ALIAS = toolAlias(0, 'create_note');
const PROMPT = 'Continue only for a reproducible problem.';
const RECORDING_CAPTION = 'The user changed a setting and the value reverted.';

function identity(claims: Record<string, unknown>): Partial<UserIdentity> {
  return { issuer: ISSUER, ...claims } as Partial<UserIdentity>;
}

function newTest() {
  const t = convexTest(schema, modules);
  t.registerComponent('betterAuth', betterAuthSchema, authModules);
  return t;
}

type Test = ReturnType<typeof newTest>;
type SeededTenant = { userId: string; orgId: string; sessionId: string };

async function seedTenant(t: Test, slug: string): Promise<SeededTenant> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const user = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'user',
        data: {
          name: slug,
          email: `${slug}@example.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    const organization = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'organization',
        data: { name: slug, slug, createdAt: now },
      },
    });
    await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'member',
        data: {
          organizationId: organization._id,
          userId: user._id,
          role: 'admin',
          createdAt: now,
        },
      },
    });
    const session = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'session',
        data: {
          expiresAt: now + 60 * 60 * 1000,
          token: `token-${slug}-${now}`,
          createdAt: now,
          updatedAt: now,
          userId: user._id,
          activeOrganizationId: organization._id,
        },
      },
    });
    return { userId: user._id, orgId: organization._id, sessionId: session._id };
  });
}

function identityFor(t: Test, tenant: SeededTenant) {
  return t.withIdentity(identity({ subject: tenant.userId, sessionId: tenant.sessionId }));
}

function testKey(): string {
  const bytes = new Uint8Array(32);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 11 + 5) % 256;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function stubEnv(orgId: string) {
  vi.stubEnv(INTEGRATION_SECRET_KEY_ENV, testKey());
  vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', SIGNING_SECRET);
  vi.stubEnv('HIGHLITE_CAPTURE_ORG_ID', orgId);
  vi.stubEnv('HIGHLITE_CAPTURE_PROCESSOR_TOKEN', PROCESSOR_TOKEN);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_ORIGIN', ARTIFACT_ORIGIN);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_TOKEN', ARTIFACT_TOKEN);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_ORG_ID', orgId);
  vi.stubEnv('HIGHLITE_AUTOMATION_EXECUTOR_URL', EXECUTOR_URL);
  vi.stubEnv('HIGHLITE_AUTOMATION_EXECUTOR_KEY', EXECUTOR_KEY);
  vi.stubEnv(MCP_SERVERS_ENV, JSON.stringify(ALLOWLIST));
}

async function seedWorkspace(t: Test, orgId: string): Promise<Id<'workspaces'>> {
  return await t.run(
    async (ctx) =>
      await ctx.db.insert('workspaces', { orgId, createdAt: Date.now(), createdBy: 'test' }),
  );
}

async function seedConnection(
  t: Test,
  options: {
    workspaceId: Id<'workspaces'>;
    orgId: string;
    providerId: string;
    config: Record<string, string>;
    secret: Record<string, string>;
  },
): Promise<Id<'integrations'>> {
  const key = await loadIntegrationSecretKey();
  if (key === null) throw new Error('Integration secret storage is not configured');
  const encrypted = await encryptIntegrationSecret(
    key,
    JSON.stringify(options.secret),
    integrationSecretAad(options.providerId, options.orgId),
  );
  return await t.run(async (ctx) => {
    const now = Date.now();
    const integrationId = await ctx.db.insert('integrations', {
      workspaceId: options.workspaceId,
      providerId: options.providerId,
      label: options.providerId,
      config: options.config,
      state: 'connected',
      createdAt: now,
      updatedAt: now,
      createdBy: 'test',
    });
    await ctx.db.insert('integrationSecrets', {
      workspaceId: options.workspaceId,
      integrationId,
      providerId: options.providerId,
      keyVersion: encrypted.keyVersion,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext,
      createdAt: now,
      updatedAt: now,
    });
    return integrationId;
  });
}

function planFor(modelId: Id<'integrations'>, toolId: Id<'integrations'>) {
  const built = buildWorkflowPlan({
    instruction: 'Continue only for a reproducible problem.',
    modelConnectionId: modelId,
    read: {
      connectionId: toolId,
      toolName: 'lookup',
      arguments: [{ name: 'query', source: { kind: 'input' } }],
    },
    write: {
      connectionId: toolId,
      toolName: 'create_note',
      arguments: [
        { name: 'title', source: { kind: 'input' } },
        { name: 'body', source: { kind: 'result_text', stepId: 's0' } },
      ],
    },
  });
  if (!built.ok) throw new Error(built.message);
  return built.value;
}

type Fixture = {
  seed: SeededTenant;
  workspaceId: Id<'workspaces'>;
  modelId: Id<'integrations'>;
  toolId: Id<'integrations'>;
  caller: ReturnType<typeof identityFor>;
};

async function setupConnections(
  t: Test,
  slug = 'plan',
  modelConfig: Record<string, string> = { defaultModel: 'gpt-test' },
): Promise<Fixture> {
  const seed = await seedTenant(t, slug);
  stubEnv(seed.orgId);
  const workspaceId = await seedWorkspace(t, seed.orgId);
  const modelId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: 'openai',
    config: modelConfig,
    secret: { apiKey: MODEL_KEY },
  });
  const toolId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: PROVIDER,
    config: {},
    secret: { token: MCP_TOKEN },
  });
  return { seed, workspaceId, modelId, toolId, caller: identityFor(t, seed) };
}

async function setupPlan(
  t: Test,
  slug = 'plan',
): Promise<Fixture & { plan: ReturnType<typeof planFor> }> {
  const fixture = await setupConnections(t, slug);
  return { ...fixture, plan: planFor(fixture.modelId, fixture.toolId) };
}

function authoringDraft(
  connectionId: Id<'integrations'>,
  options: {
    judge?: boolean;
    read?: boolean;
    write?: boolean;
  } = {},
) {
  const read = options.read !== false;
  const write = options.write !== false;
  const readStep = read
    ? {
        id: 's0',
        type: 'mcp' as const,
        connectionId,
        toolName: 'lookup',
        arguments: [{ name: 'query', source: { kind: 'input' } }],
        next: 's1',
      }
    : null;
  const writeArgs = read
    ? [
        { name: 'title', source: { kind: 'input' } },
        { name: 'body', source: { kind: 'read_result', stepId: 's0' } },
      ]
    : [
        { name: 'title', source: { kind: 'input' } },
        { name: 'body', source: { kind: 'input' } },
      ];
  if (!options.judge) {
    const steps: Array<Record<string, unknown>> = [];
    if (readStep) steps.push(readStep);
    if (write) {
      steps.push({
        id: read ? 's1' : 's0',
        type: 'mcp',
        connectionId,
        toolName: 'create_note',
        arguments: writeArgs,
        next: read && write ? 's2' : 's1',
      });
    }
    steps.push({
      id: read && write ? 's2' : 's1',
      type: 'stop',
      outcome: 'completed',
      reason: 'Mock deterministic workflow.',
    });
    return {
      version: 1,
      start: steps[0]!.id,
      steps,
      reason: 'Mock deterministic authoring plan.',
    };
  }

  const steps: Array<Record<string, unknown>> = [];
  if (readStep) steps.push(readStep);
  const judgeId = read ? 's1' : 's0';
  const conditionId = read ? 's2' : 's1';
  const writeId = read ? 's3' : 's2';
  const doneId = read ? 's4' : 's3';
  const skipId = read ? 's5' : 's4';
  steps.push({
    id: judgeId,
    type: 'judge',
    instruction: 'Continue only for a reproducible problem.',
    contextStepId: read ? 's0' : null,
    next: conditionId,
  });
  steps.push({
    id: conditionId,
    type: 'condition',
    sourceStepId: judgeId,
    path: 'decision',
    equals: true,
    trueNext: write ? writeId : doneId,
    falseNext: skipId,
  });
  if (write) {
    steps.push({
      id: writeId,
      type: 'mcp',
      connectionId,
      toolName: 'create_note',
      arguments: writeArgs,
      next: doneId,
    });
  }
  steps.push({
    id: doneId,
    type: 'stop',
    outcome: 'completed',
    reason: 'Mock judged workflow.',
  });
  steps.push({
    id: skipId,
    type: 'stop',
    outcome: 'skipped',
    reason: 'Mock judgment declined.',
  });
  return {
    version: 1,
    start: steps[0]!.id,
    steps,
    reason: 'Mock judged authoring plan.',
  };
}

function nextId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2)}`.padEnd(24, 'x');
}

async function seedCapture(
  t: Test,
  options: {
    orgId: string;
    createdAt: number;
    disclosure?: 1 | 2 | 3;
    status?: 'queued' | 'processed';
  },
) {
  const sessionId = nextId('cap');
  const id = await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(
      new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], { type: 'application/zip' }),
    );
    return await ctx.db.insert('captureUploads', {
      orgId: options.orgId,
      uploadId: nextId('upl'),
      sessionId,
      status: options.status ?? 'queued',
      sizeBytes: 4,
      workflowDisclosure: options.disclosure ?? 3,
      storageId,
      createdAt: options.createdAt,
      expiresAt: Date.now() + 60 * 60 * 1000,
    });
  });
  return { id, sessionId };
}

async function runsFor(t: Test, workspaceId: Id<'workspaces'>) {
  return await t.run(async (ctx) =>
    ctx.db
      .query('sessionAutomationRuns')
      .withIndex('by_workspace_created', (q) => q.eq('workspaceId', workspaceId))
      .collect(),
  );
}

function artifact(frames: Array<{ index: number; caption: string; transcript: string }>) {
  return {
    frames: frames.map((frame) => ({ ...frame, timestampMs: 1_000 })),
    transcriptAvailable: frames.some((frame) => frame.transcript.length > 0),
  };
}

function mockFetch(options: {
  frames: Array<{ index: number; caption: string; transcript: string }>;
  executor?: () => Response;
  authoringDraft?: unknown;
  provider?: () => Response;
  mcpTools?: Array<Record<string, unknown>>;
  mcpToolPages?: Record<string, { tools: Array<Record<string, unknown>>; nextCursor?: string }>;
  destructiveWrite?: boolean;
  mcpUrl?: string;
  tokenUrl?: string;
  token?: string;
}) {
  const calls: Array<{ url: string; body?: unknown }> = [];
  const mcpUrl = options.mcpUrl ?? MCP_URL;
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body =
      typeof init?.body === 'string' &&
      !url.startsWith(ARTIFACT_ORIGIN) &&
      init.body.startsWith('{')
        ? (JSON.parse(init.body) as unknown)
        : undefined;
    calls.push({ url, body });
    if (options.tokenUrl && url === options.tokenUrl) {
      return Response.json({
        access_token: options.token ?? 'oauth-access-token',
        token_type: 'Bearer',
        expires_in: 120,
      });
    }
    if (url.startsWith(ARTIFACT_ORIGIN)) return Response.json(artifact(options.frames));
    if (url === EXECUTOR_URL || url === automationActionsUrl(EXECUTOR_URL)) {
      return options.executor
        ? options.executor()
        : Response.json({ status: 'completed', toolCalls: 2 });
    }
    if (url.startsWith('https://api.openai.com/') || url.startsWith('https://api.anthropic.com/')) {
      if (options.provider) return options.provider();
      const serialized = JSON.stringify(body);
      const messages = (body as { messages?: { role: string }[] })?.messages ?? [];
      const searches = messages.filter((message) => message.role === 'assistant').length;
      const toolNames = [
        ...new Set(
          (
            (options.authoringDraft as { steps?: { toolName?: string }[] } | undefined)?.steps ?? []
          ).flatMap((step) => (step.toolName ? [step.toolName] : [])),
        ),
      ];
      const content = serialized.includes('HIGH_LITE_WORKFLOW_AUTHORING_V1')
        ? JSON.stringify(
            toolNames[searches]
              ? { action: 'search_tools', query: toolNames[searches] }
              : (options.authoringDraft ?? {
                  version: 1,
                  read: null,
                  write: null,
                  judge: null,
                  reason: 'none',
                }),
          )
        : '{"decision":true,"reason":"ok"}';
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content },
          },
        ],
      });
    }
    if (url === mcpUrl) {
      const rpc =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as {
              id?: number;
              method?: string;
              params?: { cursor?: string };
            })
          : {};
      if (rpc.method === 'initialize')
        return Response.json(
          {
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'service', version: '1.0.0' },
            },
          },
          { headers: { 'mcp-session-id': 'session' } },
        );
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (rpc.method === 'tools/list')
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: options.mcpToolPages?.[rpc.params?.cursor ?? ''] ?? {
            tools: options.mcpTools ?? [
              {
                name: 'lookup',
                description: 'Look up a record',
                inputSchema: {
                  type: 'object',
                  properties: { query: { type: 'string' } },
                  required: ['query'],
                  additionalProperties: false,
                },
                annotations: { readOnlyHint: true },
              },
              {
                name: 'create_note',
                description: 'Create a record',
                inputSchema: {
                  type: 'object',
                  properties: {
                    title: { type: 'string' },
                    body: { type: 'string' },
                  },
                  required: ['title', 'body'],
                  additionalProperties: false,
                },
                annotations: {
                  readOnlyHint: false,
                  destructiveHint: options.destructiveWrite ?? false,
                },
              },
            ],
          },
        });
      if (rpc.method === 'tools/call')
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: 'ok' }] },
        });
      throw new Error(`Unexpected MCP method ${String(rpc.method)}`);
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
  return { fetchMock, calls };
}

async function broker(
  t: Test,
  runId: Id<'sessionAutomationRuns'>,
  permit: string,
  body: Record<string, unknown>,
) {
  return await t.fetch(AUTOMATION_BROKER_PATH, {
    method: 'POST',
    headers: { Authorization: `Bearer ${EXECUTOR_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ runId, permit, ...body }),
  });
}

async function startRun(
  t: Test,
  fixture: Fixture,
  capture: { id: Id<'captureUploads'>; sessionId: string },
) {
  const runId = await t.run(async (ctx) => {
    const activation = await ctx.db
      .query('sessionAutomationActivations')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
      .unique();
    if (!activation) throw new Error('No activation');
    return await ctx.db.insert('sessionAutomationRuns', {
      workspaceId: fixture.workspaceId,
      ...(activation.automationId ? { automationId: activation.automationId } : {}),
      activationId: activation._id,
      captureId: capture.id,
      sessionId: capture.sessionId,
      status: 'queued',
      modelCalls: 0,
      toolCalls: 0,
      automaticAttempted: false,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60 * 60 * 1000,
    });
  });
  const permit = crypto.randomUUID();
  const started = await t.mutation(internal.sessionAutomation.start, {
    runId,
    permitHash: await automationDigest(permit),
  });
  if (!started) throw new Error('Run did not start');
  return { runId, permit };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('generic workflow authoring', () => {
  test('offers a Linear issue write from a catalog beyond the old count and byte limits', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'linear-authoring', { defaultModel: 'gpt-6.2-sol' });
    const linearUrl = 'https://mcp.linear.app/mcp';
    const linear = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: linearUrl, permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    const prompt = 'Create a Linear bug ticket in the Engineering team from the recording.';
    const { fetchMock, calls } = mockFetch({
      frames: [],
      mcpUrl: linearUrl,
      mcpToolPages: {
        '': {
          tools: Array.from({ length: 45 }, (_, index) => ({
            name: `read_${index}`,
            description: 'Read a record.',
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: 'object',
              properties: { query: { type: 'string', description: 'Description '.repeat(130) } },
            },
          })),
          nextCursor: 'linear-next',
        },
        'linear-next': {
          tools: [
            {
              name: 'save_issue',
              description: 'Create or update an issue. Omit id to create.',
              inputSchema: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  team: { type: 'string' },
                  title: { type: 'string' },
                  description: { type: 'string' },
                  labels: { type: 'array', items: { type: 'string' } },
                },
                required: ['team', 'title'],
              },
            },
          ],
        },
      },
      authoringDraft: {
        version: 1,
        start: 's0',
        steps: [
          {
            id: 's0',
            type: 'mcp',
            connectionId: linear,
            toolName: 'save_issue',
            arguments: [
              { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
              { name: 'title', source: { kind: 'literal', value: 'Bug from recording' } },
              { name: 'description', source: { kind: 'input' } },
            ],
            next: 's1',
          },
          { id: 's1', type: 'stop', outcome: 'completed', reason: 'Created the Linear issue.' },
        ],
        reason: 'Create a Linear issue with recording details.',
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    const generated = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt,
      modelId: fixture.modelId,
      connectionIds: [linear],
    });
    const provider = calls.find(({ url }) => url === 'https://api.openai.com/v1/chat/completions');
    expect(provider?.body).toMatchObject({ model: 'gpt-6.2-sol' });
    expect(JSON.stringify(provider?.body)).not.toContain('save_issue');
    expect(JSON.stringify(calls.at(-1)?.body)).toContain('save_issue');
    expect(JSON.stringify(calls.at(-1)?.body)).not.toContain('read_44');
    expect(calls.filter(({ url }) => url === linearUrl).map(({ body }) => body)).toContainEqual(
      expect.objectContaining({ method: 'tools/list', params: { cursor: 'linear-next' } }),
    );
    expect(generated.plan.steps).toContainEqual(
      expect.objectContaining({ connectionId: linear, toolName: 'save_issue', mode: 'write' }),
    );
    expect(JSON.stringify(calls)).not.toContain('tools/call');
  });

  test('logs only safe diagnostics when the configured authoring model request fails', async () => {
    const fixture = await setupConnections(newTest(), 'plan', { defaultModel: 'gpt-6.2-sol' });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fetchMock, calls } = mockFetch({
      frames: [],
      provider: () =>
        Response.json({ error: { message: 'private upstream text' } }, { status: 400 }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        fixture.caller.action(api.sessionAutomation.generate, {
          expectedOrgId: fixture.seed.orgId,
          prompt: PROMPT,
          modelId: fixture.modelId,
          connectionIds: [fixture.toolId],
        }),
      ).rejects.toThrow('The authoring model was unavailable.');
      const request = calls.find(({ url }) => url === 'https://api.openai.com/v1/chat/completions');
      expect(request?.body).toMatchObject({ model: 'gpt-6.2-sol' });
      expect(request?.body).not.toHaveProperty('temperature');
      expect(warn.mock.calls).toContainEqual([
        'Workflow authoring provider request failed',
        { provider: 'openai', modelSource: 'configured', failure: 'http', status: 400 },
      ]);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('private upstream text');
    } finally {
      warn.mockRestore();
    }
  });

  test('uses GPT-6 Luna when the OpenAI connection has no configured model', async () => {
    const fixture = await setupConnections(newTest(), 'plan', {});
    const { fetchMock, calls } = mockFetch({
      frames: [],
      authoringDraft: authoringDraft(fixture.toolId),
    });
    vi.stubGlobal('fetch', fetchMock);

    await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
    });

    const request = calls.find(({ url }) => url === 'https://api.openai.com/v1/chat/completions');
    expect(request?.body).toMatchObject({ model: 'gpt-6-luna' });
    expect(request?.body).not.toHaveProperty('temperature');
  });

  test('authors a plan from prompt and tool metadata, then saves and enables it', async () => {
    const t = newTest();
    const fixture = await setupConnections(t);
    const judgeModelId = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: 'anthropic',
      config: { defaultModel: 'claude-test' },
      secret: { apiKey: 'sk-ant-authoring-test' },
    });
    const { fetchMock, calls } = mockFetch({
      frames: [],
      authoringDraft: authoringDraft(fixture.toolId, { judge: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const generated = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId,
    });
    expect(generated.judgeIncluded).toBe(true);
    expect(generated.steps.map((step) => step.title)).toContain('Tool-free model judgment');
    expect(generated.steps.map((step) => step.title)).toContain('Write create_note');
    const judge = generated.plan.steps.find((step) => step.type === 'judge');
    expect(judge?.type === 'judge' ? judge.connectionId : null).toBe(judgeModelId);

    const authoringCall = calls.find(({ url }) => url.includes('api.openai.com'));
    expect(authoringCall?.body).toMatchObject({ model: 'gpt-test' });
    const authoringBody = JSON.stringify(
      calls.filter(({ url }) => url.includes('api.openai.com')).at(-1)?.body,
    );
    expect(authoringBody).toContain(PROMPT);
    expect(authoringBody).toContain('inputSchema');
    expect(authoringBody).toContain('query');
    expect(authoringBody).toContain('create_note');
    expect(authoringBody).not.toContain(RECORDING_CAPTION);
    expect(authoringBody).not.toContain('"frames"');
    expect(authoringBody).not.toContain('"transcript"');
    expect(authoringBody).not.toContain('captureId');
    expect(calls.some(({ url }) => url.includes('api.anthropic.com'))).toBe(false);
    const mcpMethods = calls
      .filter(({ url }) => url === MCP_URL)
      .map(({ body }) => (body as { method?: string } | undefined)?.method);
    expect(mcpMethods).toContain('tools/list');
    expect(mcpMethods).not.toContain('tools/call');

    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan: generated.plan,
    });
    const overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect((overview as { draft?: { plan?: unknown } } | null)?.draft?.plan).toEqual(
      generated.plan,
    );
    expect(overview?.planPreview?.approvalToken).toBeTruthy();

    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      revision: 1,
      expectedActiveRevision: null,
      approvalToken: overview!.planPreview!.approvalToken,
    });
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
        .unique(),
    );
    expect(activation?.plan).toEqual(generated.plan);
    expect(activation?.planConnections).toHaveLength(1);
    expect(activation?.tools).toEqual([]);
  });

  test('rejects malformed and out-of-scope authoring output', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'malformed');
    const { fetchMock: malformedFetch } = mockFetch({
      frames: [],
      provider: () =>
        Response.json({
          choices: [{ message: { role: 'assistant', content: 'not json' } }],
        }),
    });
    vi.stubGlobal('fetch', malformedFetch);
    await expect(
      fixture.caller.action(api.sessionAutomation.generate, {
        expectedOrgId: fixture.seed.orgId,
        prompt: PROMPT,
        modelId: fixture.modelId,
        connectionIds: [fixture.toolId],
        judgeModelId: null,
      }),
    ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });

    const offScope = authoringDraft(fixture.toolId);
    offScope.steps = offScope.steps.map((step) =>
      step.toolName === 'create_note' ? { ...step, toolName: 'not_eligible' } : step,
    ) as typeof offScope.steps;
    const { fetchMock: offScopeFetch } = mockFetch({
      frames: [],
      authoringDraft: offScope,
    });
    vi.stubGlobal('fetch', offScopeFetch);
    await expect(
      fixture.caller.action(api.sessionAutomation.generate, {
        expectedOrgId: fixture.seed.orgId,
        prompt: PROMPT,
        modelId: fixture.modelId,
        connectionIds: [fixture.toolId],
        judgeModelId: null,
      }),
    ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });

    const duplicateWrite = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: fixture.toolId,
          toolName: 'create_note',
          arguments: [
            { name: 'title', source: { kind: 'input' } },
            { name: 'body', source: { kind: 'input' } },
          ],
          next: 's1',
        },
        {
          id: 's1',
          type: 'mcp',
          connectionId: fixture.toolId,
          toolName: 'create_note',
          arguments: [
            { name: 'title', source: { kind: 'input' } },
            { name: 'body', source: { kind: 'input' } },
          ],
          next: 's2',
        },
        { id: 's2', type: 'stop', outcome: 'completed', reason: 'Done.' },
      ],
      reason: 'Two writes on one connection.',
    };
    const { fetchMock: duplicateFetch } = mockFetch({
      frames: [],
      authoringDraft: duplicateWrite,
    });
    vi.stubGlobal('fetch', duplicateFetch);
    await expect(
      fixture.caller.action(api.sessionAutomation.generate, {
        expectedOrgId: fixture.seed.orgId,
        prompt: PROMPT,
        modelId: fixture.modelId,
        connectionIds: [fixture.toolId],
        judgeModelId: null,
      }),
    ).rejects.toMatchObject({
      data: { code: 'invalid_workflow', message: expect.stringContaining('permits 1') },
    });
  });

  test('rejects stale approval and tampered plans', async () => {
    const t = newTest();
    const fixture = await setupPlan(t);
    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan: fixture.plan,
    });
    const overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    await expect(
      fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        revision: 1,
        expectedActiveRevision: null,
        approvalToken: `${overview!.planPreview!.approvalToken}x`,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_conflict' } });

    const tampered = JSON.parse(JSON.stringify(fixture.plan)) as typeof fixture.plan;
    const write = tampered.steps.find((step) => step.type === 'mcp' && step.mode === 'write');
    if (write && write.type === 'mcp') write.toolName = 'lookup';
    await expect(
      fixture.caller.mutation(api.sessionAutomation.save, {
        expectedOrgId: fixture.seed.orgId,
        revision: 1,
        plan: tampered,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_connections_required' } });
  });

  test('never converts or dispatches a retired legacy activation', async () => {
    const t = newTest();
    const seed = await seedTenant(t, 'legacy');
    stubEnv(seed.orgId);
    const workspaceId = await seedWorkspace(t, seed.orgId);
    const enabledAt = Date.now();
    await t.run(async (ctx) => {
      await ctx.db.insert('sessionAutomationActivations', {
        workspaceId,
        revision: 3,
        prompt: 'retired prompt',
        tools: [],
        enabledAt,
      });
    });
    const capture = await seedCapture(t, {
      orgId: seed.orgId,
      createdAt: enabledAt + 1_000,
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    expect(await runsFor(t, workspaceId)).toHaveLength(0);
  });

  test('authors workspace MCP writes only on write-enabled connections', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'custom');
    const customRead = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: MCP_URL, permission: 'read' },
      secret: { token: MCP_TOKEN },
    });
    const readDraft = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: customRead,
          toolName: 'lookup',
          arguments: [{ name: 'query', source: { kind: 'input' } }],
          next: 's1',
        },
        { id: 's1', type: 'stop', outcome: 'completed', reason: 'Custom read done.' },
      ],
      reason: 'Custom read.',
    };
    const { fetchMock, calls } = mockFetch({ frames: [], authoringDraft: readDraft });
    vi.stubGlobal('fetch', fetchMock);
    const generated = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [customRead],
      judgeModelId: null,
    });
    expect(generated.plan.steps.some((step) => step.type === 'judge')).toBe(false);
    const read = generated.plan.steps.find((step) => step.type === 'mcp');
    expect(read?.type === 'mcp' ? read.connectionId : null).toBe(customRead);
    expect(calls.some(({ url }) => url === MCP_URL)).toBe(true);

    const customWrite = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: MCP_URL, permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    const writeDraft = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: customWrite,
          toolName: 'create_note',
          arguments: [
            { name: 'title', source: { kind: 'input' } },
            { name: 'body', source: { kind: 'input' } },
          ],
          next: 's1',
        },
        { id: 's1', type: 'stop', outcome: 'completed', reason: 'Custom write done.' },
      ],
      reason: 'Custom write.',
    };
    const { fetchMock: writeFetch } = mockFetch({ frames: [], authoringDraft: writeDraft });
    vi.stubGlobal('fetch', writeFetch);
    const write = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [customWrite],
      judgeModelId: null,
    });
    expect(write.plan.steps).toContainEqual(
      expect.objectContaining({
        connectionId: customWrite,
        toolName: 'create_note',
        mode: 'write',
      }),
    );

    vi.stubGlobal(
      'fetch',
      mockFetch({
        frames: [],
        authoringDraft: {
          ...writeDraft,
          steps: writeDraft.steps.map((step) =>
            step.type === 'mcp' ? { ...step, connectionId: customRead } : step,
          ),
        },
      }).fetchMock,
    );
    await expect(
      fixture.caller.action(api.sessionAutomation.generate, {
        expectedOrgId: fixture.seed.orgId,
        prompt: PROMPT,
        modelId: fixture.modelId,
        connectionIds: [customRead],
      }),
    ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
  });

  test.each([
    [{ url: MCP_URL, permission: 'read', maxWrites: '5' }, ['custom', MCP_URL, 'read', 5]],
    [{ url: MCP_URL, permission: 'write', maxWrites: '10' }, ['custom', MCP_URL, 'write', 10]],
    [{ url: MCP_URL, permission: 'admin', maxWrites: '7' }, ['custom', MCP_URL, 'admin', 1]],
    [{ url: MCP_URL, permission: 'read' }, ['custom', MCP_URL, 'read', 1]],
  ])(
    'retains the historical custom pin slot for compatibility scope (%s)',
    async (config, expectedScope) => {
      const t = newTest();
      const fixture = await setupConnections(t, 'custom-pin');
      const customId = await seedConnection(t, {
        workspaceId: fixture.workspaceId,
        orgId: fixture.seed.orgId,
        providerId: MCP_CUSTOM_PROVIDER_ID,
        config: config as Record<string, string>,
        secret: { token: MCP_TOKEN },
      });
      const built = buildWorkflowPlan({
        instruction: PROMPT,
        modelConnectionId: fixture.modelId,
        read: {
          connectionId: customId,
          toolName: 'lookup',
          arguments: [{ name: 'query', source: { kind: 'input' } }],
        },
        write: null,
      });
      if (!built.ok) throw new Error(built.message);
      await fixture.caller.mutation(api.sessionAutomation.save, {
        expectedOrgId: fixture.seed.orgId,
        revision: 0,
        plan: built.value,
      });
      const overview = await fixture.caller.query(api.sessionAutomation.overview, {
        expectedOrgId: fixture.seed.orgId,
      });
      await fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        revision: 1,
        expectedActiveRevision: null,
        approvalToken: overview!.planPreview!.approvalToken,
      });
      const activation = await t.run(async (ctx) =>
        ctx.db
          .query('sessionAutomationActivations')
          .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
          .unique(),
      );
      expect(activation?.planConnections?.[0]?.pin.scope).toBe(JSON.stringify(expectedScope));
    },
  );
});

describe('generic workflow dispatch and broker', () => {
  async function enabledFixture(t: Test, workspaceWrite = false) {
    const base = await setupPlan(t);
    const fixture = workspaceWrite
      ? {
          ...base,
          plan: planFor(
            base.modelId,
            await seedConnection(t, {
              workspaceId: base.workspaceId,
              orgId: base.seed.orgId,
              providerId: MCP_CUSTOM_PROVIDER_ID,
              config: { url: MCP_URL, permission: 'admin' },
              secret: { token: MCP_TOKEN },
            }),
          ),
        }
      : base;
    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan: fixture.plan,
    });
    const overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      revision: 1,
      expectedActiveRevision: null,
      approvalToken: overview!.planPreview!.approvalToken,
    });
    return fixture;
  }

  test('a nonempty deterministic plan makes no runtime model call', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'deterministic');
    const authoring = mockFetch({
      frames: [],
      authoringDraft: authoringDraft(fixture.toolId, { judge: false }),
    });
    vi.stubGlobal('fetch', authoring.fetchMock);
    const generated = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: null,
    });
    expect(generated.judgeIncluded).toBe(false);
    expect(generated.plan.steps.some((step) => step.type === 'judge')).toBe(false);

    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan: generated.plan,
    });
    const overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      revision: 1,
      expectedActiveRevision: null,
      approvalToken: overview!.planPreview!.approvalToken,
    });
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
        .unique(),
    );
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 1_000,
    });
    const runtime = mockFetch({
      frames: [{ index: 1, caption: RECORDING_CAPTION, transcript: '' }],
    });
    vi.stubGlobal('fetch', runtime.fetchMock);
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    const [run] = await runsFor(t, fixture.workspaceId);
    await t.action(internal.sessionAutomationAction.run, { runId: run!._id });

    expect(
      runtime.calls.some(
        ({ url }) => url.includes('api.openai.com') || url.includes('api.anthropic.com'),
      ),
    ).toBe(false);
    const finished = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run!._id));
    expect(finished?.status).toBe('completed');
    expect(finished?.modelCalls).toBe(0);
    const executorCall = runtime.calls.find(
      ({ url }) => url === automationActionsUrl(EXECUTOR_URL),
    );
    const body = executorCall?.body as { plan?: { steps?: Array<{ type: string }> } } | undefined;
    expect(body?.plan?.steps?.some((step) => step.type === 'judge')).toBe(false);
  });

  test('empty input is skipped before any model or tool call', async () => {
    const t = newTest();
    const fixture = await enabledFixture(t);
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
        .unique(),
    );
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 1_000,
    });
    const { fetchMock, calls } = mockFetch({ frames: [] });
    vi.stubGlobal('fetch', fetchMock);
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    const [run] = await runsFor(t, fixture.workspaceId);
    await t.action(internal.sessionAutomationAction.run, { runId: run!._id });
    const finished = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run!._id));
    expect(finished?.status).toBe('skipped');
    expect(calls.map((call) => call.url)).toEqual([expect.stringContaining(ARTIFACT_ORIGIN)]);
  });

  test('dispatches the reviewed plan to the isolated executor without credentials', async () => {
    const t = newTest();
    const fixture = await enabledFixture(t);
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
        .unique(),
    );
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 1_000,
    });
    const { fetchMock, calls } = mockFetch({
      frames: [{ index: 1, caption: 'The setting reverted.', transcript: '' }],
    });
    vi.stubGlobal('fetch', fetchMock);
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    const [run] = await runsFor(t, fixture.workspaceId);
    await t.action(internal.sessionAutomationAction.run, { runId: run!._id });

    const executorCall = calls.find((call) => call.url === automationActionsUrl(EXECUTOR_URL));
    expect(executorCall).toBeDefined();
    const body = executorCall!.body as {
      mode: string;
      actionId: string;
      plan: unknown;
      grant: { tools: Array<{ name: string; alias: string; readOnly: boolean }> };
      input: string;
    };
    expect(body.mode).toBe('plan');
    expect(body.actionId).toBe('workflow-plan');
    expect(body.plan).toEqual(fixture.plan);
    expect(body.input).toContain('The setting reverted.');
    expect(body.grant.tools).toEqual([
      expect.objectContaining({ name: 'step.s0', alias: LOOKUP_ALIAS, readOnly: true }),
      expect.objectContaining({ name: 'step.s3', alias: CREATE_ALIAS, readOnly: false }),
    ]);
    const serialized = JSON.stringify(body);
    for (const secret of [MODEL_KEY, MCP_TOKEN, EXECUTOR_KEY, ARTIFACT_TOKEN]) {
      expect(serialized).not.toContain(secret);
    }
    const finished = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run!._id));
    expect(finished?.status).toBe('completed');
  });

  test.each([false, true])(
    'broker matches exact arguments and rejects repeated writes (workspace=%s)',
    async (workspaceWrite) => {
      const t = newTest();
      const fixture = await enabledFixture(t, workspaceWrite);
      if (workspaceWrite) {
        const olderCapture = await seedCapture(t, {
          orgId: fixture.seed.orgId,
          createdAt: Date.now() + 1_000,
          status: 'processed',
          disclosure: 2,
        });
        await expect(startRun(t, fixture, olderCapture)).rejects.toThrow('Run did not start');
      }
      const capture = await seedCapture(t, {
        orgId: fixture.seed.orgId,
        createdAt: Date.now() + 1_000,
        status: 'processed',
        disclosure: 3,
      });
      const run = await startRun(t, fixture, capture);
      await expect(
        t.mutation(internal.sessionAutomation.grant, {
          runId: run.runId,
          permitHash: await automationDigest(run.permit),
          tools: ['step.s0', 'step.s3'],
          modes: { 'step.s0': 'read', 'step.s3': 'write' },
        }),
      ).resolves.toBe(true);

      const { fetchMock } = mockFetch({ frames: [], destructiveWrite: workspaceWrite });
      vi.stubGlobal('fetch', fetchMock);

      const model = await broker(t, run.runId, run.permit, { op: 'model', input: {} });
      expect(model.status).toBe(403);

      const judge = await broker(t, run.runId, run.permit, {
        op: 'judge',
        input: { instruction: 'Continue?', text: 'A recording.', context: '' },
      });
      expect(await judge.json()).toEqual({ ok: true, decision: { decision: true, reason: 'ok' } });
      const secondJudge = await broker(t, run.runId, run.permit, {
        op: 'judge',
        input: { instruction: 'Continue?', text: 'A recording.', context: '' },
      });
      expect(secondJudge.status).toBe(200);
      expect(await secondJudge.json()).toEqual({
        ok: true,
        decision: { decision: true, reason: 'ok' },
      });

      const read = await broker(t, run.runId, run.permit, {
        op: 'tool',
        name: 'step.s0',
        args: { query: 'setting' },
      });
      expect(await read.json()).toEqual({ ok: true, text: 'ok' });

      const wrongArgs = await broker(t, run.runId, run.permit, {
        op: 'tool',
        name: 'step.s3',
        args: { title: 'Only a title' },
      });
      expect(await wrongArgs.json()).toEqual({ ok: false, uncertain: false });

      const write = await broker(t, run.runId, run.permit, {
        op: 'tool',
        name: 'step.s3',
        args: { title: 'A title', body: 'A body' },
      });
      expect(await write.json()).toEqual({ ok: true, text: 'ok' });
      const secondWrite = await broker(t, run.runId, run.permit, {
        op: 'tool',
        name: 'step.s3',
        args: { title: 'A title', body: 'A body' },
      });
      expect(await secondWrite.json()).toEqual({ ok: false, uncertain: false });
    },
  );

  test('broker mints, reuses, and refreshes a run-scoped OAuth token', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'oauth-broker');
    const oauthUrl = 'https://oauth-mcp.example.test/mcp';
    const tokenUrl = 'https://auth.example.test/oauth/token';
    const oauthSecret = 'oauth-client-secret-that-must-never-leak';
    const oauthToolId = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_OAUTH_PROVIDER_ID,
      config: {
        url: oauthUrl,
        tokenUrl,
        clientId: 'highlite-client',
        clientAuthMethod: 'basic',
      },
      secret: { clientSecret: oauthSecret },
    });
    const built = buildWorkflowPlan({
      instruction: PROMPT,
      modelConnectionId: fixture.modelId,
      read: {
        connectionId: oauthToolId,
        toolName: 'lookup',
        arguments: [{ name: 'query', source: { kind: 'input' } }],
      },
      write: null,
    });
    if (!built.ok) throw new Error(built.message);
    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan: built.value,
    });
    const overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      revision: 1,
      expectedActiveRevision: null,
      approvalToken: overview!.planPreview!.approvalToken,
    });
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
      status: 'processed',
    });
    const run = await startRun(t, fixture, capture);
    await expect(
      t.mutation(internal.sessionAutomation.grant, {
        runId: run.runId,
        permitHash: await automationDigest(run.permit),
        tools: ['step.s0'],
        modes: { 'step.s0': 'read' },
      }),
    ).resolves.toBe(true);

    const { fetchMock, calls } = mockFetch({
      frames: [],
      mcpUrl: oauthUrl,
      tokenUrl,
      token: 'oauth-access-token',
    });
    vi.stubGlobal('fetch', fetchMock);
    const call = () =>
      broker(t, run.runId, run.permit, {
        op: 'tool',
        name: 'step.s0',
        args: { query: 'setting' },
      });

    expect(await (await call()).json()).toEqual({ ok: true, text: 'ok' });
    expect(calls.filter(({ url }) => url === tokenUrl)).toHaveLength(1);
    const stored = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run.runId));
    expect(stored?.oauthTokens).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain('oauth-access-token');
    expect(JSON.stringify(stored)).not.toContain(oauthSecret);

    expect(await (await call()).json()).toEqual({ ok: true, text: 'ok' });
    expect(calls.filter(({ url }) => url === tokenUrl)).toHaveLength(1);

    await t.run(async (ctx) => {
      const row = await ctx.db.get('sessionAutomationRuns', run.runId);
      await ctx.db.patch('sessionAutomationRuns', run.runId, {
        oauthTokens: row!.oauthTokens!.map((token) => ({
          ...token,
          expiresAt: Date.now() + 1_000,
        })),
      });
    });
    expect(await (await call()).json()).toEqual({ ok: true, text: 'ok' });
    expect(calls.filter(({ url }) => url === tokenUrl)).toHaveLength(2);
  });
});

describe('named automations', () => {
  async function createNamed(
    t: Test,
    fixture: Fixture & { plan: ReturnType<typeof planFor> },
    name: string,
    plan = fixture.plan,
  ) {
    return await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name,
      prompt: PROMPT,
      plan,
    });
  }

  async function namedDetail(t: Test, fixture: Fixture, automationId: Id<'sessionAutomations'>) {
    return await fixture.caller.query(api.sessionAutomation.detail, {
      expectedOrgId: fixture.seed.orgId,
      automationId,
    });
  }

  async function enableNamed(
    t: Test,
    fixture: Fixture,
    automationId: Id<'sessionAutomations'>,
    revision: number,
  ) {
    const detail = await namedDetail(t, fixture, automationId);
    if (!detail?.planPreview || detail.activeRevision !== null) {
      throw new Error('No fresh approval preview');
    }
    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      automationId,
      revision,
      expectedActiveRevision: null,
      approvalToken: detail.planPreview.approvalToken,
    });
  }

  async function runsForAutomation(t: Test, automationId: Id<'sessionAutomations'>) {
    return await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationRuns')
        .withIndex('by_automation_created', (q) => q.eq('automationId', automationId))
        .collect(),
    );
  }

  test('keeps two same-workspace automations isolated in list, detail, status, and dispatch', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-two');
    const triage = await createNamed(t, fixture, 'Triage follow-up');
    const escalate = await createNamed(t, fixture, 'Escalate blocker');
    expect(triage.id).not.toBe(escalate.id);
    expect(triage.status).toBe('draft');
    expect(escalate.status).toBe('draft');

    const list = await fixture.caller.query(api.sessionAutomation.list, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(list?.automations.map((entry) => entry.name).sort()).toEqual([
      'Escalate blocker',
      'Triage follow-up',
    ]);
    expect(list?.automations.every((entry) => entry.status === 'draft')).toBe(true);

    const triageDetail = await namedDetail(t, fixture, triage.id);
    const escalateDetail = await namedDetail(t, fixture, escalate.id);
    expect(triageDetail?.name).toBe('Triage follow-up');
    expect(escalateDetail?.name).toBe('Escalate blocker');
    expect(triageDetail?.runs).toEqual([]);
    expect(escalateDetail?.runs).toEqual([]);

    await enableNamed(t, fixture, triage.id, triage.revision);
    const triageEnabled = await namedDetail(t, fixture, triage.id);
    const escalateStillDraft = await namedDetail(t, fixture, escalate.id);
    expect(triageEnabled?.status).toBe('enabled');
    expect(triageEnabled?.activeRevision).toBe(1);
    expect(escalateStillDraft?.status).toBe('draft');
    expect(escalateStillDraft?.activeRevision).toBeNull();

    // An approval minted for one automation never enables another.
    await expect(
      fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        automationId: escalate.id,
        revision: escalate.revision,
        expectedActiveRevision: null,
        approvalToken: triageEnabled!.planPreview!.approvalToken,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_conflict' } });

    await enableNamed(t, fixture, escalate.id, escalate.revision);

    const activationTime = await t.run(async (ctx) => {
      const row = await ctx.db.get('sessionAutomations', escalate.id);
      return row!.updatedAt!;
    });
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activationTime + 1_000,
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });

    const allRuns = await runsFor(t, fixture.workspaceId);
    expect(allRuns).toHaveLength(2);
    expect(allRuns.map((run) => run.automationId).sort()).toEqual([triage.id, escalate.id].sort());
    expect(await runsForAutomation(t, triage.id)).toHaveLength(1);
    expect(await runsForAutomation(t, escalate.id)).toHaveLength(1);

    // Re-running the producer cannot create a second run for the same
    // capture and automation.
    const captureRow = await t.run(async (ctx) => ctx.db.get('captureUploads', capture.id));
    await t.run(async (ctx) => {
      await enqueueSessionAutomation(ctx, captureRow!);
      await enqueueSessionAutomation(ctx, captureRow!);
    });
    expect(await runsFor(t, fixture.workspaceId)).toHaveLength(2);

    const triageWithRun = await namedDetail(t, fixture, triage.id);
    const escalateWithRun = await namedDetail(t, fixture, escalate.id);
    expect(triageWithRun?.runs).toHaveLength(1);
    expect(escalateWithRun?.runs).toHaveLength(1);
    expect(triageWithRun?.runInProgress).toBe(true);
    expect(escalateWithRun?.runInProgress).toBe(true);

    await fixture.caller.mutation(api.sessionAutomation.pause, {
      expectedOrgId: fixture.seed.orgId,
      automationId: triage.id,
      expectedActiveRevision: 1,
    });
    const paused = await namedDetail(t, fixture, triage.id);
    const stillEnabled = await namedDetail(t, fixture, escalate.id);
    expect(paused?.status).toBe('paused');
    expect(paused?.activeRevision).toBeNull();
    expect(paused?.runs).toHaveLength(1);
    expect(stillEnabled?.status).toBe('enabled');
    expect(stillEnabled?.activeRevision).toBe(1);
    expect(stillEnabled?.runs).toHaveLength(1);

    const afterPause = await fixture.caller.query(api.sessionAutomation.list, {
      expectedOrgId: fixture.seed.orgId,
    });
    const statuses = Object.fromEntries(
      afterPause!.automations.map((entry) => [entry.name, entry.status]),
    );
    expect(statuses).toEqual({
      'Triage follow-up': 'paused',
      'Escalate blocker': 'enabled',
    });
  });

  test('lists and opens an unnamed legacy singleton with a clear default name', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'named-legacy');
    const legacyId = await t.run(async (ctx) =>
      ctx.db.insert('sessionAutomations', {
        workspaceId: fixture.workspaceId,
        revision: 1,
        prompt: 'Retired draft prompt',
        modelId: null,
        toolIds: [],
        reviewedIssue: false,
      }),
    );

    const list = await fixture.caller.query(api.sessionAutomation.list, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(list?.automations).toHaveLength(1);
    expect(list?.automations[0]).toMatchObject({
      id: legacyId,
      name: 'Untitled automation',
      status: 'draft',
      activeRevision: null,
    });

    const detail = await namedDetail(t, fixture, legacyId);
    expect(detail).toMatchObject({
      name: 'Untitled automation',
      status: 'draft',
      activeRevision: null,
    });
    expect(detail?.canvas).toBeUndefined();
    expect(detail?.runs).toEqual([]);
  });

  test('rejects a guessed automation id from another tenant', async () => {
    const t = newTest();
    const owner = await setupPlan(t, 'named-owner');
    const other = await setupPlan(t, 'named-other');
    const owned = await createNamed(t, owner, 'Owner automation');

    expect(
      await other.caller.query(api.sessionAutomation.detail, {
        expectedOrgId: other.seed.orgId,
        automationId: owned.id,
      }),
    ).toBeNull();
    expect(
      await other.caller.query(api.sessionAutomation.list, {
        expectedOrgId: other.seed.orgId,
      }),
    ).toMatchObject({ automations: [] });

    await expect(
      other.caller.mutation(api.sessionAutomation.save, {
        expectedOrgId: other.seed.orgId,
        automationId: owned.id,
        name: 'Stolen name',
        revision: 1,
        plan: other.plan,
      }),
    ).rejects.toMatchObject({ data: { code: 'automation_not_found' } });
    await expect(
      other.caller.mutation(api.sessionAutomation.pause, {
        expectedOrgId: other.seed.orgId,
        automationId: owned.id,
        expectedActiveRevision: 1,
      }),
    ).rejects.toMatchObject({ data: { code: 'automation_not_found' } });

    expect(
      await owner.caller.query(api.sessionAutomation.detail, {
        expectedOrgId: owner.seed.orgId,
        automationId: owned.id,
      }),
    ).toMatchObject({ name: 'Owner automation' });
  });

  test('rejects a stale revision and a stale same-plan approval', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-stale');
    const first = await createNamed(t, fixture, 'Stable name');
    const second = await createNamed(t, fixture, 'Second name');

    const firstDetail = await namedDetail(t, fixture, first.id);
    const secondDetail = await namedDetail(t, fixture, second.id);
    expect(firstDetail?.planPreview?.approvalToken).toBeTruthy();
    expect(secondDetail?.planPreview?.approvalToken).toBeTruthy();

    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: first.id,
      name: 'Stable name',
      revision: 1,
      plan: fixture.plan,
    });
    await expect(
      fixture.caller.mutation(api.sessionAutomation.save, {
        expectedOrgId: fixture.seed.orgId,
        automationId: first.id,
        name: 'Stable name',
        revision: 1,
        plan: fixture.plan,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_conflict' } });

    // An approval for a different automation with the same plan and revision
    // is not interchangeable.
    await expect(
      fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        automationId: second.id,
        revision: second.revision,
        expectedActiveRevision: null,
        approvalToken: firstDetail!.planPreview!.approvalToken,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_conflict' } });

    const saved = await namedDetail(t, fixture, first.id);
    expect(saved?.draft.revision).toBe(2);
    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: first.id,
      name: 'Stable name',
      revision: 2,
      plan: fixture.plan,
    });
    await expect(
      fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        automationId: first.id,
        revision: 2,
        expectedActiveRevision: null,
        approvalToken: saved!.planPreview!.approvalToken,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_conflict' } });

    const fresh = await namedDetail(t, fixture, first.id);
    expect(fresh?.draft.revision).toBe(3);
    expect(fresh?.planPreview?.revision).toBe(3);
  });

  test('fails closed when the workspace run cap is already exhausted', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-cap');
    const automation = await createNamed(t, fixture, 'Capped automation');
    await enableNamed(t, fixture, automation.id, automation.revision);
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', automation.id))
        .unique(),
    );
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let index = 0; index < 20; index += 1) {
        await ctx.db.insert('sessionAutomationRuns', {
          workspaceId: fixture.workspaceId,
          automationId: automation.id,
          activationId: activation!._id,
          captureId: capture.id,
          sessionId: capture.sessionId,
          status: 'completed',
          modelCalls: 0,
          toolCalls: 0,
          automaticAttempted: false,
          createdAt: now - index,
          expiresAt: now + 60 * 60 * 1000,
        });
      }
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    expect(await runsFor(t, fixture.workspaceId)).toHaveLength(20);
  });
});

describe('saved plan gate', () => {
  const invalidPlan: WorkflowPlan = {
    version: 1,
    start: 's0',
    steps: [{ id: 's1', type: 'stop', outcome: 'completed', reason: 'Never reached.' }],
  };

  function twoWritePlan(connectionId: Id<'integrations'>): WorkflowPlan {
    const write = (id: string, next: string) => ({
      id,
      type: 'mcp' as const,
      connectionId,
      toolName: 'create_note',
      mode: 'write' as const,
      arguments: [
        { name: 'title', source: { kind: 'input' as const } },
        { name: 'body', source: { kind: 'input' as const } },
      ],
      next,
    });
    return {
      version: 1,
      start: 's0',
      steps: [
        write('s0', 's1'),
        write('s1', 's2'),
        { id: 's2', type: 'stop', outcome: 'completed', reason: 'Done.' },
      ],
    };
  }

  async function insertSavedPlan(
    t: Test,
    fixture: Fixture,
    plan: WorkflowPlan,
  ): Promise<Id<'sessionAutomations'>> {
    return await t.run(async (ctx) =>
      ctx.db.insert('sessionAutomations', {
        workspaceId: fixture.workspaceId,
        revision: 1,
        prompt: PROMPT,
        modelId: null,
        toolIds: [fixture.toolId],
        plan,
      }),
    );
  }

  test('a structurally invalid saved plan never breaks views or mints an approval', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'invalid-saved');
    const id = await insertSavedPlan(t, fixture, invalidPlan);

    const detail = await fixture.caller.query(api.sessionAutomation.detail, {
      expectedOrgId: fixture.seed.orgId,
      automationId: id,
    });
    expect(detail).toMatchObject({ id, name: 'Untitled automation', status: 'draft' });
    expect(detail?.draft.plan).toBeUndefined();
    expect(detail?.canvas).toBeUndefined();
    expect(detail?.planPreview).toBeUndefined();

    const overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(overview?.draft.plan).toBeUndefined();
    expect(overview?.planPreview).toBeUndefined();

    const list = await fixture.caller.query(api.sessionAutomation.list, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(list?.automations).toHaveLength(1);

    for (const call of [
      () =>
        fixture.caller.mutation(api.sessionAutomation.createDraft, {
          expectedOrgId: fixture.seed.orgId,
          name: 'Invalid create',
          plan: invalidPlan,
        }),
      () =>
        fixture.caller.mutation(api.sessionAutomation.save, {
          expectedOrgId: fixture.seed.orgId,
          revision: 1,
          plan: invalidPlan,
        }),
      () =>
        fixture.caller.mutation(api.sessionAutomation.enable, {
          expectedOrgId: fixture.seed.orgId,
          revision: 1,
          expectedActiveRevision: null,
          approvalToken: 'p2.invalid.invalid',
        }),
    ]) {
      await expect(call()).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
    }
  });

  test('a saved plan over the connection write budget has no token and cannot be enabled', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'over-budget');
    const overBudget = twoWritePlan(fixture.toolId);
    const id = await insertSavedPlan(t, fixture, overBudget);

    const detail = await fixture.caller.query(api.sessionAutomation.detail, {
      expectedOrgId: fixture.seed.orgId,
      automationId: id,
    });
    expect(detail?.draft.plan).toEqual(overBudget);
    expect(detail?.canvas?.plan).toEqual(overBudget);
    expect(detail?.canvas?.source).toBe('draft');
    expect(detail?.planPreview).toBeUndefined();

    const overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(overview?.draft.plan).toEqual(overBudget);
    expect(overview?.planPreview).toBeUndefined();

    await expect(
      fixture.caller.mutation(api.sessionAutomation.save, {
        expectedOrgId: fixture.seed.orgId,
        revision: 1,
        plan: overBudget,
      }),
    ).rejects.toMatchObject({
      data: { code: 'invalid_workflow', message: expect.stringContaining('permits 1') },
    });
    await expect(
      fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        revision: 1,
        expectedActiveRevision: null,
        approvalToken: 'p2.invalid.invalid',
      }),
    ).rejects.toMatchObject({
      data: { code: 'invalid_workflow', message: expect.stringContaining('permits 1') },
    });
  });
});
