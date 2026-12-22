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
import {
  mintWorkflowPlanApproval,
  verifyWorkflowPlanApproval,
} from './automations/workflowPlanApproval';
import { buildWorkflowPlan, compileWorkflowPlanSource } from './automations/workflowPlan';
import type { WorkflowPlan } from './automations/workflowPlan';
import { WORKFLOW_AUTHORING_LIMITS } from './automations/workflowAuthoring';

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
const OFFICIAL_LINEAR_URL = 'https://mcp.linear.app/mcp';
const LINEAR_ANNOTATION = 'Detailed Linear field guidance. '.repeat(80);

function largeLinearSaveIssueSchema() {
  return {
    $comment: LINEAR_ANNOTATION,
    title: LINEAR_ANNOTATION,
    description: LINEAR_ANNOTATION,
    examples: [{ team: 'Engineering', title: 'Bug from recording' }],
    default: { team: 'Engineering' },
    type: 'object',
    properties: {
      id: { type: 'string', description: LINEAR_ANNOTATION, title: LINEAR_ANNOTATION },
      team: { type: 'string', description: LINEAR_ANNOTATION },
      title: { type: 'string', description: LINEAR_ANNOTATION },
      description: { type: 'string', description: LINEAR_ANNOTATION },
      priority: {
        type: 'integer',
        enum: [0, 1, 2, 3, 4],
        description: LINEAR_ANNOTATION,
      },
      labels: {
        type: 'array',
        items: { type: 'string', description: LINEAR_ANNOTATION },
        description: LINEAR_ANNOTATION,
      },
    },
    required: ['team', 'title'],
    additionalProperties: false,
  };
}

function structuralOversizedSchema() {
  return {
    type: 'object',
    properties: Object.fromEntries(
      Array.from({ length: 400 }, (_, index) => [
        `field_${index}`,
        { type: 'string', pattern: '^[a-z]+$' },
      ]),
    ),
    required: Array.from({ length: 400 }, (_, index) => `field_${index}`),
    additionalProperties: false,
  };
}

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

let siteSeedCounter = 0;

async function seedEmbed(
  t: Test,
  workspaceId: Id<'workspaces'>,
  options: { name?: string; origin?: string } = {},
): Promise<Id<'embeds'>> {
  siteSeedCounter += 1;
  const origin = options.origin ?? `https://automation-site-${siteSeedCounter}.example.test`;
  const publicKey = `pk_test_automation_${String(siteSeedCounter).padStart(20, '0')}`;
  return await t.run(
    async (ctx) =>
      await ctx.db.insert('embeds', {
        workspaceId,
        name: options.name ?? `Automation site ${siteSeedCounter}`,
        origin,
        publicKey,
        metadata: {},
        createdAt: Date.now(),
        createdBy: 'test',
      }),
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
    disclosure?: 1 | 2 | 3 | 4;
    status?: 'queued' | 'processed';
    embedId?: Id<'embeds'>;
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
      ...(options.embedId !== undefined ? { embedId: options.embedId } : {}),
      status: options.status ?? 'queued',
      sizeBytes: 4,
      workflowDisclosure: options.disclosure ?? 4,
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
  sessionContext?: unknown;
  frameBytes?: Uint8Array;
  mcpTools?: Array<Record<string, unknown>>;
  mcpToolPages?: Record<string, { tools: Array<Record<string, unknown>>; nextCursor?: string }>;
  destructiveWrite?: boolean;
  mcpIsError?: boolean;
  mcpErrorMessage?: string;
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
    if (url.startsWith(ARTIFACT_ORIGIN)) {
      if (url.endsWith('/context')) {
        return options.sessionContext === undefined
          ? new Response(null, { status: 404 })
          : Response.json(options.sessionContext);
      }
      if (/\/frames\/\d+$/.test(url)) {
        return options.frameBytes === undefined
          ? new Response(null, { status: 404 })
          : new Response(new Blob([new Uint8Array(options.frameBytes)], { type: 'image/png' }), {
              status: 200,
              headers: { 'Content-Type': 'image/png' },
            });
      }
      return Response.json(artifact(options.frames));
    }
    if (url === EXECUTOR_URL || url === automationActionsUrl(EXECUTOR_URL)) {
      return options.executor
        ? options.executor()
        : Response.json({
            status: 'completed',
            toolCalls: 2,
            outcome: { code: 'stop', reason: 'Approved write completed.' },
          });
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
      if (url === 'https://api.openai.com/v1/responses') {
        return Response.json({
          status: 'completed',
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: content }],
            },
          ],
        });
      }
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
          result: options.mcpIsError
            ? {
                isError: true,
                content: options.mcpErrorMessage
                  ? [{ type: 'text', text: options.mcpErrorMessage }]
                  : [],
              }
            : { content: [{ type: 'text', text: 'ok' }] },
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
    expect(provider?.body).toMatchObject({
      model: 'gpt-6.2-sol',
      response_format: { type: 'json_object' },
    });
    expect(JSON.stringify(provider?.body)).toContain('save_issue');
    expect(JSON.stringify(provider?.body)).not.toContain('read_44');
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

  test('offers a Linear create tool on the first turn for a conditional graph without runtime MCP calls', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'linear-conditional', {
      defaultModel: 'gpt-6.2-sol',
    });
    const judgeModelId = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: 'anthropic',
      config: { defaultModel: 'claude-test' },
      secret: { apiKey: 'sk-ant-authoring-test' },
    });
    const linearUrl = 'https://mcp.linear.app/mcp';
    const linear = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: linearUrl, permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    const prompt = 'When a recording shows a bug, create a Linear issue for the Engineering team.';
    const draft = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'judge',
          instruction: 'Does the recording show a bug?',
          contextStepId: null,
          next: 's1',
        },
        {
          id: 's1',
          type: 'condition',
          sourceStepId: 's0',
          path: 'decision',
          equals: true,
          trueNext: 's2',
          falseNext: 's4',
        },
        {
          id: 's2',
          type: 'mcp',
          connectionId: linear,
          toolName: 'save_issue',
          arguments: [
            { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
            { name: 'title', source: { kind: 'input' } },
            { name: 'description', source: { kind: 'input' } },
          ],
          next: 's3',
        },
        { id: 's3', type: 'stop', outcome: 'completed', reason: 'Created the Linear issue.' },
        { id: 's4', type: 'stop', outcome: 'skipped', reason: 'Recording did not show a bug.' },
      ],
      reason: 'Create a Linear issue when the recording shows a bug.',
    };
    const { fetchMock, calls } = mockFetch({
      frames: [],
      mcpUrl: linearUrl,
      mcpTools: [
        ...Array.from({ length: 8 }, (_, index) => ({
          name: `read_${index}`,
          description: 'Read a record.',
          annotations: { readOnlyHint: true },
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        })),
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
            },
            required: ['team', 'title'],
          },
        },
      ],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(draft) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const generated = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt,
      modelId: fixture.modelId,
      connectionIds: [linear],
      judgeModelId,
    });
    const providerCalls = calls.filter(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    expect(providerCalls).toHaveLength(1);
    expect(providerCalls[0]?.body).toMatchObject({
      model: 'gpt-6.2-sol',
      response_format: { type: 'json_object' },
    });
    const firstBody = JSON.stringify(providerCalls[0]?.body);
    expect(firstBody).toContain('save_issue');
    expect(firstBody).toContain('Create or update an issue');
    expect(firstBody).not.toContain('read_7');
    expect(generated.plan.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'judge' }),
        expect.objectContaining({ type: 'condition' }),
        expect.objectContaining({
          type: 'mcp',
          connectionId: linear,
          toolName: 'save_issue',
          mode: 'write',
        }),
      ]),
    );
    const mcpMethods = calls
      .filter(({ url }) => url === linearUrl)
      .map(({ body }) => (body as { method?: string } | undefined)?.method);
    expect(mcpMethods).toContain('tools/list');
    expect(mcpMethods).not.toContain('tools/call');
    expect(calls.some(({ url }) => url === EXECUTOR_URL)).toBe(false);

    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan: generated.plan,
    });
    const overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(overview?.planPreview?.approvalToken).toBeTruthy();
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
        .unique(),
    );
    expect(activation).toBeNull();
  });

  test('authors and dispatches a >8KiB annotated Linear save_issue with a compact runtime schema', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'linear-large-schema', {
      defaultModel: 'gpt-6.2-sol',
    });
    const linear = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: OFFICIAL_LINEAR_URL, permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    const largeSchema = largeLinearSaveIssueSchema();
    expect(new TextEncoder().encode(JSON.stringify(largeSchema)).byteLength).toBeGreaterThan(8_192);
    const prompt = 'When a recording shows a bug, create a Linear issue for the Engineering team.';
    const draft = {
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
            { name: 'title', source: { kind: 'input' } },
            { name: 'description', source: { kind: 'input' } },
          ],
          next: 's1',
        },
        { id: 's1', type: 'stop', outcome: 'completed', reason: 'Created the Linear issue.' },
      ],
      reason: 'Create a Linear issue when the recording shows a bug.',
    };
    const authoring = mockFetch({
      frames: [],
      mcpUrl: OFFICIAL_LINEAR_URL,
      mcpTools: [
        ...Array.from({ length: 12 }, (_, index) => ({
          name: `read_${index}`,
          description: 'Read a record.',
          annotations: { readOnlyHint: true },
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        })),
        {
          name: 'save_issue',
          description: 'Create or update an issue. Omit id to create.',
          inputSchema: largeSchema,
        },
      ],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(draft) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', authoring.fetchMock);

    const generated = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt,
      modelId: fixture.modelId,
      connectionIds: [linear],
      judgeModelId: null,
    });
    const providerCalls = authoring.calls.filter(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    expect(providerCalls).toHaveLength(1);
    const firstBody = JSON.stringify(providerCalls[0]?.body);
    expect(firstBody).toContain('save_issue');
    expect(firstBody).toContain('Detailed Linear field guidance.');
    expect(new TextEncoder().encode(firstBody).byteLength).toBeGreaterThan(8_192);
    expect(generated.plan.steps).toContainEqual(
      expect.objectContaining({
        type: 'mcp',
        connectionId: linear,
        toolName: 'save_issue',
        mode: 'write',
      }),
    );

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
      mcpUrl: OFFICIAL_LINEAR_URL,
      mcpTools: [
        {
          name: 'save_issue',
          description: 'Create or update an issue. Omit id to create.',
          inputSchema: largeSchema,
        },
      ],
    });
    vi.stubGlobal('fetch', runtime.fetchMock);
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    const [run] = await runsFor(t, fixture.workspaceId);
    await t.action(internal.sessionAutomationAction.run, { runId: run!._id });

    const executorCall = runtime.calls.find(
      ({ url }) => url === automationActionsUrl(EXECUTOR_URL),
    );
    expect(executorCall).toBeDefined();
    const body = executorCall!.body as {
      grant: {
        tools: Array<{ name: string; inputSchema: Record<string, unknown> }>;
      };
    };
    const grant = body.grant.tools[0]!;
    expect(grant.name).toBe('step.s0');
    expect(
      new TextEncoder().encode(JSON.stringify(grant.inputSchema)).byteLength,
    ).toBeLessThanOrEqual(8_192);
    expect(grant.inputSchema).toMatchObject({
      type: 'object',
      required: ['team', 'title'],
      additionalProperties: false,
      properties: {
        description: { type: 'string' },
        team: { type: 'string' },
        title: { type: 'string' },
        priority: { type: 'integer', enum: [0, 1, 2, 3, 4] },
        labels: { type: 'array', items: { type: 'string' } },
      },
    });
    const compacted = JSON.stringify(grant.inputSchema);
    expect(compacted).not.toContain('Detailed Linear field guidance.');
    expect(compacted).not.toContain('$comment');
    expect(compacted).not.toContain('"examples"');
    expect(compacted).not.toContain('"default"');
    const finished = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run!._id));
    expect(finished?.status).toBe('completed');
  });

  test('logs safe official Linear save_issue inclusion diagnostics on rejection', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'linear-diagnostics', {
      defaultModel: 'gpt-6.2-sol',
    });
    const linear = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: OFFICIAL_LINEAR_URL, permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const invalidDraft = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: linear,
          toolName: 'save_issue',
          arguments: [{ name: 'title', source: { kind: 'input' } }],
          next: 's1',
        },
        { id: 's1', type: 'stop', outcome: 'completed', reason: 'Missing required team.' },
      ],
      reason: 'Create a Linear issue.',
    };
    const { fetchMock } = mockFetch({
      frames: [],
      mcpUrl: OFFICIAL_LINEAR_URL,
      mcpTools: [
        {
          name: 'save_issue',
          description: 'Create or update an issue. Omit id to create.',
          inputSchema: largeLinearSaveIssueSchema(),
        },
      ],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(invalidDraft) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        fixture.caller.action(api.sessionAutomation.generate, {
          expectedOrgId: fixture.seed.orgId,
          prompt: 'When a recording shows a bug, create a Linear issue.',
          modelId: fixture.modelId,
          connectionIds: [linear],
          judgeModelId: null,
        }),
      ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
      const rejection = warn.mock.calls.find(
        ([message]) => message === 'Workflow authoring rejected the model draft',
      );
      expect(rejection?.[1]).toMatchObject({
        provider: 'openai',
        modelSource: 'configured',
        searchCount: 0,
        shortlistedTools: 1,
        offeredReads: 0,
        offeredWrites: 1,
        eligibleReads: 0,
        eligibleWrites: 1,
        largeToolSchemas: 1,
        runtimeIncompatibleToolSchemas: 0,
        officialLinearSaveIssueEligible: true,
        officialLinearSaveIssueShortlisted: true,
        officialLinearSaveIssueOffered: true,
        stage: 'tools',
      });
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain('Detailed Linear field guidance.');
      expect(logged).not.toContain('inputSchema');
      expect(logged).not.toContain('save_issue');
      expect(logged).not.toContain(MCP_TOKEN);
      expect(logged).not.toContain(fixture.seed.orgId);
    } finally {
      warn.mockRestore();
    }
  });

  test('fails closed when an oversized schema cannot fit the runtime bound', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'linear-uncompactable');
    const linear = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: OFFICIAL_LINEAR_URL, permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const authoring = mockFetch({
      frames: [],
      mcpUrl: OFFICIAL_LINEAR_URL,
      mcpTools: [
        {
          name: 'save_issue',
          description: 'Create or update an issue. Omit id to create.',
          inputSchema: structuralOversizedSchema(),
        },
      ],
    });
    vi.stubGlobal('fetch', authoring.fetchMock);
    try {
      await expect(
        fixture.caller.action(api.sessionAutomation.generate, {
          expectedOrgId: fixture.seed.orgId,
          prompt: 'Create a Linear issue.',
          modelId: fixture.modelId,
          connectionIds: [linear],
        }),
      ).rejects.toMatchObject({ data: { code: 'workflow_connections_required' } });
      expect(warn.mock.calls).toContainEqual([
        'Workflow authoring found no eligible tools',
        expect.objectContaining({
          eligibleReads: 0,
          eligibleWrites: 0,
          largeToolSchemas: 0,
          runtimeIncompatibleToolSchemas: 1,
          officialLinearSaveIssueEligible: false,
        }),
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  test('logs safe final rejection diagnostics with search and offered counts', async () => {
    const fixture = await setupConnections(newTest(), 'reject-diagnostics', {
      defaultModel: 'gpt-6.2-sol',
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let providerCalls = 0;
    const { fetchMock } = mockFetch({
      frames: [],
      provider: () => {
        providerCalls += 1;
        const content =
          providerCalls === 1
            ? JSON.stringify({ action: 'search_tools', query: 'create_note' })
            : JSON.stringify({
                version: 1,
                start: 's0',
                steps: [
                  {
                    id: 's0',
                    type: 'mcp',
                    connectionId: 'secret-connection-id',
                    toolName: 'create_note',
                    arguments: [
                      { name: 'title', source: { kind: 'literal', value: 'raw private draft' } },
                    ],
                    next: 's1',
                  },
                  { id: 's1', type: 'stop', outcome: 'completed', reason: 'raw draft reason' },
                ],
                reason: 'raw draft reason',
              });
        return Response.json({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        fixture.caller.action(api.sessionAutomation.generate, {
          expectedOrgId: fixture.seed.orgId,
          prompt: 'Look up a record and create a note.',
          modelId: fixture.modelId,
          connectionIds: [fixture.toolId],
          judgeModelId: null,
        }),
      ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
      const rejection = warn.mock.calls.find(
        ([message]) => message === 'Workflow authoring rejected the model draft',
      );
      expect(rejection?.[1]).toMatchObject({
        provider: 'openai',
        modelSource: 'configured',
        searchCount: 1,
        shortlistedTools: expect.any(Number),
        offeredReads: 1,
        offeredWrites: 1,
        eligibleReads: 1,
        eligibleWrites: 1,
        largeToolSchemas: 0,
        runtimeIncompatibleToolSchemas: 0,
        officialLinearSaveIssueEligible: false,
        officialLinearSaveIssueShortlisted: false,
        officialLinearSaveIssueOffered: false,
        stage: 'tools',
      });
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain('raw private draft');
      expect(logged).not.toContain('raw draft reason');
      expect(logged).not.toContain('secret-connection-id');
      expect(logged).not.toContain('inputSchema');
      expect(logged).not.toContain(fixture.seed.orgId);
      expect(logged).not.toContain(MCP_TOKEN);
      expect(logged).not.toContain('create_note');
    } finally {
      warn.mockRestore();
    }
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

  test('uses selected generation and runtime models instead of connection defaults', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'selected-models');
    const { fetchMock, calls } = mockFetch({
      frames: [],
      authoringDraft: authoringDraft(fixture.toolId, { judge: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      model: 'gpt-6.2-sol',
      connectionIds: [fixture.toolId],
      judgeModelId: fixture.modelId,
      judgeModel: 'gpt-6-luna',
    });
    const authoringCall = calls.find(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    expect(authoringCall?.body).toMatchObject({ model: 'gpt-6.2-sol' });

    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Selected models',
      prompt: PROMPT,
      modelId: fixture.modelId,
      model: 'gpt-6.2-sol',
      judgeModelId: fixture.modelId,
      judgeModel: 'gpt-6-luna',
      plan: fixture.plan,
    });
    const detail = await fixture.caller.query(api.sessionAutomation.detail, {
      expectedOrgId: fixture.seed.orgId,
      automationId: draft.id,
    });
    expect(detail?.draft).toMatchObject({
      modelId: fixture.modelId,
      model: 'gpt-6.2-sol',
      judgeModelId: fixture.modelId,
      judgeModel: 'gpt-6-luna',
    });
    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      automationId: draft.id,
      revision: draft.revision,
      expectedActiveRevision: null,
      approvalToken: detail!.planPreview!.approvalToken,
    });
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', draft.id))
        .unique(),
    );
    expect(activation?.model?.model).toBe('gpt-6-luna');

    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 1_000,
      status: 'processed',
      disclosure: 4,
    });
    const run = await startRun(t, fixture, capture);
    await t.mutation(internal.sessionAutomation.grant, {
      runId: run.runId,
      permitHash: await automationDigest(run.permit),
      tools: ['step.s0', 'step.s3'],
      modes: { 'step.s0': 'read', 'step.s3': 'write' },
    });
    const judge = await broker(t, run.runId, run.permit, {
      op: 'judge',
      input: { stepId: 's1', instruction: 'Continue?', text: 'A recording.', context: '' },
    });
    expect(await judge.json()).toEqual({ ok: true, decision: { decision: true, reason: 'ok' } });
    const runtimeCall = calls.find(({ url }) => url === 'https://api.openai.com/v1/responses');
    expect(runtimeCall?.body).toMatchObject({ model: 'gpt-6-luna' });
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

  test('repairs a rejected authoring draft with bounded validation feedback', async () => {
    const fixture = await setupConnections(newTest(), 'authoring-repair');
    const payload = authoringDraft(fixture.toolId);
    const invalidDraft = JSON.parse(JSON.stringify(payload)) as {
      steps: Array<{ toolName?: string; arguments?: Array<{ name: string }> }>;
    };
    for (const step of invalidDraft.steps) {
      if (step.toolName === 'create_note') {
        step.arguments = step.arguments?.filter((binding) => binding.name !== 'body');
      }
    }
    let providerCalls = 0;
    const { fetchMock, calls } = mockFetch({
      frames: [],
      provider: () => {
        providerCalls += 1;
        const content =
          providerCalls === 1 ? JSON.stringify(invalidDraft) : JSON.stringify(payload);
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content },
            },
          ],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    const generated = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt: 'Look up a record and create a note.',
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: null,
    });
    expect(generated.plan.steps).toContainEqual(
      expect.objectContaining({ type: 'mcp', toolName: 'create_note', mode: 'write' }),
    );
    expect(providerCalls).toBe(2);
    const providerRequests = calls.filter(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    expect(providerRequests).toHaveLength(2);
    const repairRequest = JSON.stringify(providerRequests[1]?.body);
    expect(repairRequest).toContain('omitted required argument body');
    expect(repairRequest).toContain('failed server validation');
    expect(repairRequest).toContain('Mock deterministic authoring plan.');
  });

  test('repairs a rejected plan patch with bounded validation feedback', async () => {
    const fixture = await setupPlan(newTest(), 'patch-repair');
    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Patch repair',
      prompt: PROMPT,
      plan: fixture.plan,
    });
    const judge = fixture.plan.steps.find((step) => step.type === 'judge');
    if (!judge || judge.type !== 'judge') throw new Error('Expected a judge step in fixture.');
    const replacement = {
      id: judge.id,
      type: 'judge',
      instruction: 'Updated judgment instruction.',
      contextStepId: judge.contextStepId,
      next: judge.next,
    };
    let providerCalls = 0;
    const { fetchMock, calls } = mockFetch({
      frames: [],
      provider: () => {
        providerCalls += 1;
        const content = JSON.stringify({
          operations: [
            providerCalls === 1
              ? { op: 'replace', step: { ...replacement, id: 'missing' } }
              : { op: 'replace', step: replacement },
          ],
          reason: 'Update the judgment instruction.',
        });
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content },
            },
          ],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    const patched = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: fixture.modelId,
      patch: {
        automationId: draft.id,
        revision: draft.revision,
        instruction: 'Update the judgment instruction.',
      },
    });
    expect(providerCalls).toBe(2);
    expect(patched.plan.steps).toContainEqual(
      expect.objectContaining({
        id: judge.id,
        instruction: 'Updated judgment instruction.',
      }),
    );
    const providerRequests = calls.filter(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    const repairRequest = JSON.stringify(providerRequests[1]?.body);
    expect(repairRequest).toContain('replacement step must keep an existing step id');
    expect(repairRequest).toContain('Your patch failed server validation.');
  });

  test('bounds authoring validation repair attempts', async () => {
    const fixture = await setupConnections(newTest(), 'authoring-repair-limit');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let providerCalls = 0;
    const { fetchMock } = mockFetch({
      frames: [],
      provider: () => {
        providerCalls += 1;
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'not json' },
            },
          ],
        });
      },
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
      ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
      expect(providerCalls).toBe(1 + WORKFLOW_AUTHORING_LIMITS.repairRounds);
      const rejections = warn.mock.calls.filter(
        ([message]) => message === 'Workflow authoring rejected the model draft',
      );
      expect(rejections).toHaveLength(1 + WORKFLOW_AUTHORING_LIMITS.repairRounds);
      expect(
        rejections.map(([, details]) => (details as { repairAttempt: number }).repairAttempt),
      ).toEqual([0, 1, 2, 3]);
    } finally {
      warn.mockRestore();
    }
  });

  test('stops on a skipped no-plan draft with an actionable error instead of repairing', async () => {
    const fixture = await setupConnections(newTest(), 'authoring-no-plan');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let providerCalls = 0;
    const noPlan = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'stop',
          outcome: 'skipped',
          reason: 'Analyzing the recording and selecting screenshots requires a runtime model.',
        },
      ],
      reason: 'No runnable plan with runtime judgment disabled.',
    };
    const { fetchMock } = mockFetch({
      frames: [],
      provider: () => {
        providerCalls += 1;
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(noPlan) },
            },
          ],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        fixture.caller.action(api.sessionAutomation.generate, {
          expectedOrgId: fixture.seed.orgId,
          prompt: 'Analyze the session and create a Linear issue with relevant screenshots.',
          modelId: fixture.modelId,
          connectionIds: [fixture.toolId],
          judgeModelId: null,
        }),
      ).rejects.toMatchObject({ data: { code: 'workflow_no_runnable_plan' } });
      expect(providerCalls).toBe(1);
      const rejection = warn.mock.calls.find(
        ([message]) => message === 'Workflow authoring rejected the model draft',
      );
      expect(rejection?.[1]).toMatchObject({
        stage: 'no_plan',
        repairAttempt: 0,
        judgeAvailable: false,
      });
    } finally {
      warn.mockRestore();
    }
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

  test('patches a saved plan on one branch without saving or changing other nodes', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'patch-linear', { defaultModel: 'gpt-6.2-sol' });
    const judgeModelId = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: 'anthropic',
      config: { defaultModel: 'claude-test' },
      secret: { apiKey: 'sk-ant-patch-test' },
    });
    const linear = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: OFFICIAL_LINEAR_URL, permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    const prompt = 'When a recording shows a bug, create a Linear issue for the Engineering team.';
    const basePlan: WorkflowPlan = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'judge',
          connectionId: judgeModelId,
          instruction: 'Does the recording show a bug?',
          contextStepId: null,
          next: 's1',
        },
        {
          id: 's1',
          type: 'condition',
          sourceStepId: 's0',
          path: 'decision',
          equals: true,
          trueNext: 's2',
          falseNext: 's4',
        },
        {
          id: 's2',
          type: 'mcp',
          connectionId: linear,
          toolName: 'save_issue',
          mode: 'write',
          arguments: [
            { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
            { name: 'title', source: { kind: 'input' } },
            { name: 'description', source: { kind: 'input' } },
          ],
          next: 's3',
        },
        { id: 's3', type: 'stop', outcome: 'completed', reason: 'Created the Linear issue.' },
        { id: 's4', type: 'stop', outcome: 'skipped', reason: 'Recording did not show a bug.' },
      ],
    };
    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Linear bug',
      prompt,
      plan: basePlan,
    });
    const before = await t.run(async (ctx) => ctx.db.get('sessionAutomations', draft.id));
    const instruction =
      'Add a second tool-free judgment on only the true branch that writes a concise Linear issue title based on what failed, and use its reason as the issue title. Keep everything else unchanged.';
    const patchResponse = {
      operations: [
        {
          op: 'insert_after',
          anchorId: 's1',
          edge: 'true',
          steps: [
            {
              id: 's5',
              type: 'judge',
              instruction:
                'Write a concise Linear issue title based on what failed in the recording.',
              contextStepId: null,
              next: 's2',
            },
          ],
        },
        {
          op: 'replace',
          step: {
            id: 's2',
            type: 'mcp',
            connectionId: linear,
            toolName: 'save_issue',
            arguments: [
              { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
              { name: 'title', source: { kind: 'judge_reason', stepId: 's5' } },
              { name: 'description', source: { kind: 'input' } },
            ],
            next: 's3',
          },
        },
      ],
      reason: 'Add a title judge on the true branch only.',
    };
    const { fetchMock, calls } = mockFetch({
      frames: [],
      mcpUrl: OFFICIAL_LINEAR_URL,
      mcpTools: [
        {
          name: 'save_issue',
          description: 'Create or update an issue. Omit id to create.',
          inputSchema: {
            type: 'object',
            properties: {
              team: { type: 'string' },
              title: { type: 'string' },
              description: { type: 'string' },
            },
            required: ['team', 'title'],
          },
        },
      ],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(patchResponse) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const patched = await fixture.caller.action(api.sessionAutomation.generate, {
      expectedOrgId: fixture.seed.orgId,
      prompt,
      modelId: fixture.modelId,
      connectionIds: [linear],
      judgeModelId,
      patch: { automationId: draft.id, revision: draft.revision, instruction },
    });
    const providerCall = calls.find(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    if (!providerCall) throw new Error('Expected an authoring provider call.');
    const providerBody = JSON.stringify(providerCall.body);
    expect(providerBody).toContain(instruction);
    expect(providerBody).toContain('save_issue');
    expect(providerBody).toContain('insert_after');
    expect(providerBody).not.toContain(RECORDING_CAPTION);
    const providerMessages = (
      providerCall.body as {
        messages: Array<{ role: string; content: string }>;
      }
    ).messages;
    const patchUser = JSON.parse(providerMessages.at(-1)!.content) as {
      plan: { steps: Array<{ id: string }> };
    };
    expect(patchUser.plan.steps.map((step) => step.id)).toEqual(['s0', 's1', 's2', 's3', 's4']);
    const mcpMethods = calls
      .filter(({ url }) => url === OFFICIAL_LINEAR_URL)
      .map(({ body }) => (body as { method?: string } | undefined)?.method);
    expect(mcpMethods).toContain('tools/list');
    expect(mcpMethods).not.toContain('tools/call');

    expect(patched.judgeIncluded).toBe(true);
    const steps = new Map(patched.plan.steps.map((step) => [step.id, step]));
    expect(patched.plan.steps.map((step) => step.id)).toEqual(['s0', 's1', 's5', 's2', 's3', 's4']);
    expect(steps.get('s0')).toEqual(basePlan.steps[0]);
    expect(steps.get('s1')).toEqual({ ...basePlan.steps[1], trueNext: 's5' });
    expect(steps.get('s5')).toEqual({
      id: 's5',
      type: 'judge',
      connectionId: judgeModelId,
      instruction: 'Write a concise Linear issue title based on what failed in the recording.',
      contextStepId: null,
      next: 's2',
    });
    expect(steps.get('s2')).toMatchObject({
      type: 'mcp',
      connectionId: linear,
      toolName: 'save_issue',
      mode: 'write',
      next: 's3',
      arguments: [
        { name: 'team', source: { kind: 'literal', value: 'Engineering' } },
        { name: 'title', source: { kind: 'judge_reason', stepId: 's5' } },
        { name: 'description', source: { kind: 'input' } },
      ],
    });
    expect(steps.get('s3')).toEqual(basePlan.steps[3]);
    expect(steps.get('s4')).toEqual(basePlan.steps[4]);

    const after = await t.run(async (ctx) => ctx.db.get('sessionAutomations', draft.id));
    expect(after).toEqual(before);
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
        .unique(),
    );
    expect(activation).toBeNull();

    const saved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: draft.id,
      revision: draft.revision,
      plan: patched.plan,
    });
    expect(saved.revision).toBe(draft.revision + 1);
    expect(saved.plan).toEqual(patched.plan);
    expect(saved.planPreview?.approvalToken).toBeTruthy();
    expect(saved.planPreview?.approvalToken).not.toBe(draft.planPreview?.approvalToken);
  });

  test('rejects a stale patch revision before calling the model', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'patch-stale');
    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Stale target',
      prompt: PROMPT,
      plan: fixture.plan,
    });
    const saved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: draft.id,
      revision: draft.revision,
      plan: fixture.plan,
    });
    expect(saved.revision).toBe(draft.revision + 1);
    const { fetchMock, calls } = mockFetch({ frames: [] });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      fixture.caller.action(api.sessionAutomation.generate, {
        expectedOrgId: fixture.seed.orgId,
        prompt: PROMPT,
        modelId: fixture.modelId,
        connectionIds: [fixture.toolId],
        judgeModelId: fixture.modelId,
        patch: {
          automationId: draft.id,
          revision: draft.revision,
          instruction: 'Change the title.',
        },
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_conflict' } });
    expect(calls).toHaveLength(0);
    const row = await t.run(async (ctx) => ctx.db.get('sessionAutomations', draft.id));
    expect(row?.revision).toBe(saved.revision);
    expect(row?.plan).toEqual(fixture.plan);
  });

  test('rejects a cross-tenant patch target without revealing or changing it', async () => {
    const t = newTest();
    const owner = await setupPlan(t, 'patch-owner');
    const draft = await owner.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: owner.seed.orgId,
      name: 'Private plan',
      prompt: PROMPT,
      plan: owner.plan,
    });
    const other = await setupPlan(t, 'patch-other');
    const before = await t.run(async (ctx) => ctx.db.get('sessionAutomations', draft.id));
    const { fetchMock, calls } = mockFetch({ frames: [] });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      other.caller.action(api.sessionAutomation.generate, {
        expectedOrgId: other.seed.orgId,
        prompt: PROMPT,
        modelId: other.modelId,
        connectionIds: [other.toolId],
        judgeModelId: other.modelId,
        patch: {
          automationId: draft.id,
          revision: draft.revision,
          instruction: 'Change the title.',
        },
      }),
    ).rejects.toMatchObject({ data: { code: 'automation_not_found' } });
    expect(calls).toHaveLength(0);
    const after = await t.run(async (ctx) => ctx.db.get('sessionAutomations', draft.id));
    expect(after).toEqual(before);
  });

  test('rejects a whole-plan rewrite returned in patch mode', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'patch-rewrite');
    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Rewrite target',
      prompt: PROMPT,
      plan: fixture.plan,
    });
    const { fetchMock } = mockFetch({
      frames: [],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(fixture.plan) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      fixture.caller.action(api.sessionAutomation.generate, {
        expectedOrgId: fixture.seed.orgId,
        prompt: PROMPT,
        modelId: fixture.modelId,
        connectionIds: [fixture.toolId],
        judgeModelId: fixture.modelId,
        patch: {
          automationId: draft.id,
          revision: draft.revision,
          instruction: 'Rewrite the whole plan.',
        },
      }),
    ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
    const row = await t.run(async (ctx) => ctx.db.get('sessionAutomations', draft.id));
    expect(row?.plan).toEqual(fixture.plan);
    expect(row?.revision).toBe(draft.revision);
  });
});

describe('interactive workflow design', () => {
  test('design returns a wrapped ready workflow without persisting state', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'design-ready');
    const readyDraft = authoringDraft(fixture.toolId);
    const { fetchMock, calls } = mockFetch({
      frames: [],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(readyDraft) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fixture.caller.action(api.sessionAutomation.design, {
      expectedOrgId: fixture.seed.orgId,
      prompt: 'Look up a record and create a note.',
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: null,
    });
    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') throw new Error('Expected a ready design.');
    expect(result.judgeIncluded).toBe(false);
    expect(result.steps?.length).toBeGreaterThan(0);
    expect(result.plan.steps).toContainEqual(
      expect.objectContaining({ type: 'mcp', toolName: 'lookup', mode: 'read' }),
    );
    expect(
      calls.filter(({ url }) => url === 'https://api.openai.com/v1/chat/completions'),
    ).toHaveLength(1);
    const rows = await t.run(async (ctx) => ctx.db.query('sessionAutomations').collect());
    expect(rows).toEqual([]);
  });

  test('design asks one targeted clarification with a non-executable outline and optional choices', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'design-question');
    const question = {
      kind: 'question',
      question: 'Which Linear team should receive the issue?',
      choices: ['Engineering', 'Design'],
      outline: [
        { label: 'Read the recording', unresolved: false },
        { label: 'Create the issue in the selected team', unresolved: true },
      ],
    };
    const { fetchMock, calls } = mockFetch({
      frames: [],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(question) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fixture.caller.action(api.sessionAutomation.design, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: null,
    });
    expect(result).toEqual({
      kind: 'question',
      question: question.question,
      choices: question.choices,
      outline: question.outline,
    });
    const providerCall = calls.find(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    const body = JSON.stringify(providerCall?.body);
    expect(body).toContain('clarification question');
    expect(body).toContain('non-executable');
    const mcpMethods = calls
      .filter(({ url }) => url === MCP_URL)
      .map(({ body }) => (body as { method?: string } | undefined)?.method);
    expect(mcpMethods).not.toContain('tools/call');
    const rows = await t.run(async (ctx) => ctx.db.query('sessionAutomations').collect());
    expect(rows).toEqual([]);
  });

  test('design includes bounded turns as untrusted data and returns ready after answers', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'design-turns');
    const turns = Array.from({ length: 12 }, (_, index) => ({
      question: `Question ${index + 1}?`,
      answer: `Answer ${index + 1}.`,
    }));
    const { fetchMock, calls } = mockFetch({
      frames: [],
      authoringDraft: authoringDraft(fixture.toolId),
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fixture.caller.action(api.sessionAutomation.design, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: null,
      turns,
    });
    expect(result.kind).toBe('ready');
    const providerCall = calls.find(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    const messages = (providerCall?.body as { messages: Array<{ role: string; content: string }> })
      ?.messages;
    expect(messages?.[0]?.content).toContain('turns');
    expect(messages?.[0]?.content).toContain('untrusted bounded data');
    const user = JSON.parse(messages?.at(-1)?.content ?? '{}') as { turns?: unknown };
    expect(user.turns).toEqual(turns);
  });

  test('design flows from clarification question through answer to validated compiled plan and save', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'design-e2e');
    const question = {
      kind: 'question',
      question: 'Which team should receive the issue?',
      choices: ['Engineering', 'Design'],
      outline: [
        { label: 'Look up the recorded issue details', unresolved: false },
        { label: 'Create the note for the chosen team', unresolved: true },
      ],
    };
    const readyDraft = authoringDraft(fixture.toolId, { judge: true });
    const completed = readyDraft.steps.find(
      (step) => step.type === 'stop' && step.outcome === 'completed',
    );
    if (!completed) throw new Error('Expected a completed stop.');
    completed.reason = 'Created the note in the Engineering team.';
    let providerCalls = 0;
    const { fetchMock, calls } = mockFetch({
      frames: [],
      provider: () => {
        providerCalls += 1;
        const content = providerCalls === 1 ? JSON.stringify(question) : JSON.stringify(readyDraft);
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content },
            },
          ],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    const baseArgs = {
      expectedOrgId: fixture.seed.orgId,
      prompt: 'Look up the record and create a note in the chosen team.',
      modelId: fixture.modelId,
      model: 'gpt-test',
      connectionIds: [fixture.toolId],
      judgeModelId: fixture.modelId,
      judgeModel: 'gpt-test',
    };

    const asked = await fixture.caller.action(api.sessionAutomation.design, {
      ...baseArgs,
      turns: [],
    });
    expect(asked).toEqual({
      kind: 'question',
      question: question.question,
      choices: question.choices,
      outline: question.outline,
    });
    if (asked.kind !== 'question') throw new Error('Expected a clarification question.');
    const answer = 'Engineering';
    const ready = await fixture.caller.action(api.sessionAutomation.design, {
      ...baseArgs,
      turns: [{ question: asked.question, answer }],
    });
    expect(ready.kind).toBe('ready');
    if (ready.kind !== 'ready') throw new Error('Expected a ready design.');
    expect(ready.judgeIncluded).toBe(true);
    expect(ready.steps?.map((step) => step.type)).toEqual(
      expect.arrayContaining(['mcp', 'judge', 'condition', 'stop']),
    );
    expect(ready.plan.steps).toContainEqual(
      expect.objectContaining({
        type: 'judge',
        connectionId: fixture.modelId,
        contextStepId: 's0',
      }),
    );
    expect(ready.plan.steps).toContainEqual(
      expect.objectContaining({ type: 'mcp', toolName: 'lookup', mode: 'read' }),
    );
    expect(ready.plan.steps).toContainEqual(
      expect.objectContaining({ type: 'mcp', toolName: 'create_note', mode: 'write' }),
    );
    expect(ready.plan.steps).toContainEqual(
      expect.objectContaining({ type: 'condition', sourceStepId: 's1', equals: true }),
    );
    expect(ready.plan.steps).toContainEqual(
      expect.objectContaining({
        type: 'stop',
        outcome: 'completed',
        reason: 'Created the note in the Engineering team.',
      }),
    );

    const providerRequests = calls.filter(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    expect(providerRequests).toHaveLength(2);
    for (const request of providerRequests) {
      expect(request.body).toMatchObject({
        model: 'gpt-test',
        max_completion_tokens: WORKFLOW_AUTHORING_LIMITS.outputTokens,
      });
    }
    const firstRequest = providerRequests[0];
    const secondRequest = providerRequests[1];
    if (!firstRequest || !secondRequest) throw new Error('Expected two provider requests.');
    const firstMessages = (
      firstRequest.body as { messages: Array<{ role: string; content: string }> }
    ).messages;
    expect(firstMessages[0]?.content).toContain('clarification question');
    expect(JSON.parse(firstMessages.at(-1)?.content ?? '{}')).toMatchObject({
      prompt: baseArgs.prompt,
      turns: [],
    });
    expect(JSON.parse(firstMessages.at(-1)?.content ?? '{}')).not.toHaveProperty('basePlan');
    const secondMessages = (
      secondRequest.body as { messages: Array<{ role: string; content: string }> }
    ).messages;
    expect(secondMessages[0]?.content).toContain('untrusted bounded data');
    expect(JSON.parse(secondMessages.at(-1)?.content ?? '{}').turns).toEqual([
      { question: asked.question, answer },
    ]);
    const mcpMethods = calls
      .filter(({ url }) => url === MCP_URL)
      .map(({ body }) => (body as { method?: string } | undefined)?.method);
    expect(mcpMethods).not.toContain('tools/call');

    const source = compileWorkflowPlanSource(ready.plan);
    expect(source).toContain('if (text.trim().length === 0)');
    expect(source).toContain('await tools.step["s0"](args0)');
    expect(source).toContain('await tools.agent.judge({ step: "s1"');
    expect(source).toContain('await tools.step["s3"](args3)');
    expect(source).toContain(
      'return { status: "completed", reason: "Created the note in the Engineering team.", stepId: "s4" }',
    );

    const created = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Clarified workflow',
      prompt: baseArgs.prompt,
      modelId: fixture.modelId,
      model: 'gpt-test',
      judgeModelId: fixture.modelId,
      judgeModel: 'gpt-test',
      plan: ready.plan,
    });
    expect(created.plan).toEqual(ready.plan);
    expect(created.revision).toBe(1);
    expect(created.planPreview?.approvalToken).toBeTruthy();
    expect(created.planPreview?.steps).toEqual(ready.steps);
    const saved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: created.id,
      name: 'Clarified workflow saved',
      prompt: baseArgs.prompt,
      modelId: fixture.modelId,
      model: 'gpt-test',
      judgeModelId: fixture.modelId,
      judgeModel: 'gpt-test',
      revision: created.revision,
      plan: ready.plan,
    });
    expect(saved.revision).toBe(2);
    expect(saved.plan).toEqual(ready.plan);
    expect(saved.planPreview?.approvalToken).toBeTruthy();
    const stored = await t.run(async (ctx) => ctx.db.get('sessionAutomations', created.id));
    expect(stored?.plan).toEqual(ready.plan);
    if (!stored?.plan) throw new Error('Expected a saved workflow plan.');
    expect(compileWorkflowPlanSource(stored.plan)).toBe(source);
    expect(await t.run(async (ctx) => ctx.db.query('sessionAutomationRuns').collect())).toEqual([]);
  });

  test('design edits from basePlan and returns the updated canonical plan', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'design-base-plan');
    const draft = authoringDraft(fixture.toolId, { judge: true });
    const completed = draft.steps.find(
      (step) => step.type === 'stop' && step.outcome === 'completed',
    );
    if (!completed) throw new Error('Expected a completed stop.');
    completed.reason = 'Updated from the current plan.';
    const { fetchMock, calls } = mockFetch({
      frames: [],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(draft) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fixture.caller.action(api.sessionAutomation.design, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: fixture.modelId,
      basePlan: fixture.plan,
    });
    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') throw new Error('Expected a ready edit.');
    expect(result.judgeIncluded).toBe(true);
    expect(result.plan.steps).toContainEqual(
      expect.objectContaining({
        type: 'stop',
        outcome: 'completed',
        reason: 'Updated from the current plan.',
      }),
    );
    const providerCall = calls.find(
      ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
    );
    const messages = (providerCall?.body as { messages: Array<{ role: string; content: string }> })
      ?.messages;
    const user = JSON.parse(messages?.at(-1)?.content ?? '{}') as {
      basePlan?: WorkflowPlan;
    };
    expect(user.basePlan).toEqual(fixture.plan);
    const rows = await t.run(async (ctx) => ctx.db.query('sessionAutomations').collect());
    expect(rows).toEqual([]);
  });

  test('design accepts bounded patch operations against basePlan', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'design-base-plan-patch');
    const judge = fixture.plan.steps.find((step) => step.type === 'judge');
    if (!judge || judge.type !== 'judge') throw new Error('Expected a judge step.');
    const patch = {
      operations: [
        {
          op: 'replace',
          step: {
            id: judge.id,
            type: 'judge',
            instruction: 'Updated instruction from the base plan.',
            contextStepId: judge.contextStepId,
            next: judge.next,
          },
        },
      ],
      reason: 'Update the judgment instruction.',
    };
    const { fetchMock } = mockFetch({
      frames: [],
      provider: () =>
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(patch) },
            },
          ],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await fixture.caller.action(api.sessionAutomation.design, {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: fixture.modelId,
      basePlan: fixture.plan,
    });
    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') throw new Error('Expected a ready edit.');
    expect(result.plan.steps).toContainEqual(
      expect.objectContaining({
        id: judge.id,
        type: 'judge',
        instruction: 'Updated instruction from the base plan.',
      }),
    );
  });

  test('design repairs a malformed clarification question with bounded feedback', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'design-question-repair');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let providerCalls = 0;
    const { fetchMock, calls } = mockFetch({
      frames: [],
      provider: () => {
        providerCalls += 1;
        const content =
          providerCalls === 1
            ? JSON.stringify({
                kind: 'question',
                question: 'Which team?',
                choices: ['Engineering'],
                outline: [{ label: 'Create the issue', unresolved: true, steps: [] }],
              })
            : JSON.stringify({
                kind: 'question',
                question: 'Which team should receive the issue?',
                choices: ['Engineering'],
                outline: [{ label: 'Create the issue', unresolved: true }],
              });
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content },
            },
          ],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = await fixture.caller.action(api.sessionAutomation.design, {
        expectedOrgId: fixture.seed.orgId,
        prompt: PROMPT,
        modelId: fixture.modelId,
        connectionIds: [fixture.toolId],
        judgeModelId: null,
      });
      expect(result).toEqual({
        kind: 'question',
        question: 'Which team should receive the issue?',
        choices: ['Engineering'],
        outline: [{ label: 'Create the issue', unresolved: true }],
      });
      expect(providerCalls).toBe(2);
      const providerCallsLogged = calls.filter(
        ({ url }) => url === 'https://api.openai.com/v1/chat/completions',
      );
      expect(providerCallsLogged).toHaveLength(2);
      expect(JSON.stringify(providerCallsLogged[1]?.body)).toContain(
        'non-executable label and unresolved flag',
      );
    } finally {
      warn.mockRestore();
    }
  });

  test('design bounds repeated malformed clarification repairs', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'design-question-repair-limit');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let providerCalls = 0;
    const { fetchMock } = mockFetch({
      frames: [],
      provider: () => {
        providerCalls += 1;
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  kind: 'question',
                  question: 'Which team?',
                  choices: [],
                  outline: [{ label: 'Do it', unresolved: true, steps: [] }],
                }),
              },
            },
          ],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(
        fixture.caller.action(api.sessionAutomation.design, {
          expectedOrgId: fixture.seed.orgId,
          prompt: PROMPT,
          modelId: fixture.modelId,
          connectionIds: [fixture.toolId],
          judgeModelId: null,
        }),
      ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
      expect(providerCalls).toBe(1 + WORKFLOW_AUTHORING_LIMITS.repairRounds);
    } finally {
      warn.mockRestore();
    }
  });

  test('design rejects invalid turns, conflicting bases, and invalid base plans before calling the model', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'design-invalid-inputs');
    const { fetchMock, calls } = mockFetch({ frames: [] });
    vi.stubGlobal('fetch', fetchMock);
    const baseArgs = {
      expectedOrgId: fixture.seed.orgId,
      prompt: PROMPT,
      modelId: fixture.modelId,
      connectionIds: [fixture.toolId],
      judgeModelId: fixture.modelId,
    };
    const invalidTurns = [
      Array.from({ length: 13 }, (_, index) => ({
        question: `Question ${index}`,
        answer: `Answer ${index}`,
      })),
      [{ question: 'x'.repeat(501), answer: 'ok' }],
      [{ question: 'ok', answer: 'y'.repeat(1_001) }],
      [{ question: '', answer: 'ok' }],
    ];
    for (const turns of invalidTurns) {
      await expect(
        fixture.caller.action(api.sessionAutomation.design, { ...baseArgs, turns }),
      ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
    }
    const invalidBase = JSON.parse(JSON.stringify(fixture.plan)) as WorkflowPlan;
    const first = invalidBase.steps[0]!;
    if (!('next' in first)) throw new Error('Expected a next edge.');
    first.next = 's0';
    await expect(
      fixture.caller.action(api.sessionAutomation.design, {
        ...baseArgs,
        basePlan: invalidBase,
      }),
    ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Conflict target',
      prompt: PROMPT,
      plan: fixture.plan,
    });
    await expect(
      fixture.caller.action(api.sessionAutomation.design, {
        ...baseArgs,
        basePlan: fixture.plan,
        patch: {
          automationId: draft.id,
          revision: draft.revision,
          instruction: 'Change it.',
        },
      }),
    ).rejects.toMatchObject({ data: { code: 'invalid_workflow' } });
    expect(calls).toHaveLength(0);
  });

  test('design revalidates basePlan tools against live selected connections before calling the model', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'design-base-ineligible');
    const foreign = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: PROVIDER,
      config: {},
      secret: { token: MCP_TOKEN },
    });
    const basePlan = JSON.parse(JSON.stringify(fixture.plan)) as WorkflowPlan;
    const toolStep = basePlan.steps.find((step) => step.type === 'mcp');
    if (!toolStep || toolStep.type !== 'mcp') throw new Error('Expected an MCP step.');
    toolStep.connectionId = foreign;
    const { fetchMock, calls } = mockFetch({ frames: [] });
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      fixture.caller.action(api.sessionAutomation.design, {
        expectedOrgId: fixture.seed.orgId,
        prompt: PROMPT,
        modelId: fixture.modelId,
        connectionIds: [fixture.toolId],
        judgeModelId: fixture.modelId,
        basePlan,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_connections_required' } });
    expect(calls.some(({ url }) => url === 'https://api.openai.com/v1/chat/completions')).toBe(
      false,
    );
  });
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
    expect(finished?.outcome).toEqual({ code: 'empty_input' });
    expect(calls.map((call) => call.url)).toEqual([expect.stringContaining(ARTIFACT_ORIGIN)]);
  });

  test('stores bounded stop reason and failing tool step from executor outcomes', async () => {
    const t = newTest();
    const fixture = await enabledFixture(t);
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
        .unique(),
    );
    const skippedCapture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 1_000,
    });
    const skippedRuntime = mockFetch({
      frames: [{ index: 1, caption: RECORDING_CAPTION, transcript: '' }],
      executor: () =>
        Response.json({
          status: 'skipped',
          toolCalls: 0,
          outcome: { code: 'stop', reason: 'Recording did not show a bug.', stepId: 's4' },
        }),
    });
    vi.stubGlobal('fetch', skippedRuntime.fetchMock);
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: skippedCapture.sessionId,
      status: 'processed',
    });
    const skippedRun = (await runsFor(t, fixture.workspaceId)).find(
      (entry) => entry.sessionId === skippedCapture.sessionId,
    );
    await t.action(internal.sessionAutomationAction.run, { runId: skippedRun!._id });
    const skippedFinished = await t.run(async (ctx) =>
      ctx.db.get('sessionAutomationRuns', skippedRun!._id),
    );
    expect(skippedFinished?.status).toBe('skipped');
    expect(skippedFinished?.outcome).toEqual({
      code: 'stop',
      reason: 'Recording did not show a bug.',
      stepId: 's4',
    });

    const failedCapture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 2_000,
    });
    const failedRuntime = mockFetch({
      frames: [{ index: 1, caption: RECORDING_CAPTION, transcript: '' }],
      executor: () =>
        Response.json({
          status: 'failed',
          toolCalls: 1,
          outcome: { code: 'tool_failed', stepId: 's3' },
        }),
    });
    vi.stubGlobal('fetch', failedRuntime.fetchMock);
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: failedCapture.sessionId,
      status: 'processed',
    });
    const failedRun = (await runsFor(t, fixture.workspaceId)).find(
      (entry) => entry.sessionId === failedCapture.sessionId,
    );
    await t.action(internal.sessionAutomationAction.run, { runId: failedRun!._id });
    const failedFinished = await t.run(async (ctx) =>
      ctx.db.get('sessionAutomationRuns', failedRun!._id),
    );
    expect(failedFinished?.status).toBe('failed');
    expect(failedFinished?.outcome).toEqual({ code: 'tool_failed', stepId: 's3' });
  });

  test('rejects invalid executor outcome detail and records a safe fallback', async () => {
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
    const runtime = mockFetch({
      frames: [{ index: 1, caption: RECORDING_CAPTION, transcript: '' }],
      executor: () =>
        Response.json({
          status: 'failed',
          toolCalls: 0,
          outcome: { code: 'tool_failed', reason: 'x'.repeat(301), stepId: 'bad step' },
        }),
    });
    vi.stubGlobal('fetch', runtime.fetchMock);
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    const [run] = await runsFor(t, fixture.workspaceId);
    await t.action(internal.sessionAutomationAction.run, { runId: run!._id });
    const finished = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run!._id));
    expect(finished?.status).toBe('failed');
    expect(finished?.outcome).toEqual({ code: 'invalid_outcome' });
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

  test('fails closed at runtime when a live schema cannot fit the executor grant bound', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'runtime-uncompactable');
    const linear = await seedConnection(t, {
      workspaceId: fixture.workspaceId,
      orgId: fixture.seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: OFFICIAL_LINEAR_URL, permission: 'admin' },
      secret: { token: MCP_TOKEN },
    });
    const plan: WorkflowPlan = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'mcp',
          connectionId: linear,
          toolName: 'save_issue',
          mode: 'write',
          arguments: [{ name: 'team', source: { kind: 'literal', value: 'Engineering' } }],
          next: 's1',
        },
        { id: 's1', type: 'stop', outcome: 'completed', reason: 'Created the issue.' },
      ],
    };
    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan,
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
      mcpUrl: OFFICIAL_LINEAR_URL,
      mcpTools: [
        {
          name: 'save_issue',
          description: 'Create or update an issue. Omit id to create.',
          inputSchema: structuralOversizedSchema(),
        },
      ],
    });
    vi.stubGlobal('fetch', runtime.fetchMock);
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    const [run] = await runsFor(t, fixture.workspaceId);
    await t.action(internal.sessionAutomationAction.run, { runId: run!._id });

    expect(runtime.calls.some(({ url }) => url === automationActionsUrl(EXECUTOR_URL))).toBe(false);
    const finished = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run!._id));
    expect(finished?.status).toBe('failed');
  });

  test('a failed workspace write records the failing step on the run', async () => {
    const t = newTest();
    const fixture = await enabledFixture(t, true);
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
      status: 'processed',
      disclosure: 4,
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
    const { fetchMock } = mockFetch({
      frames: [],
      destructiveWrite: true,
      mcpIsError: true,
      mcpErrorMessage: 'Team is required.',
    });
    vi.stubGlobal('fetch', fetchMock);
    const write = await broker(t, run.runId, run.permit, {
      op: 'tool',
      name: 'step.s3',
      args: { title: 'A title', body: 'A body' },
    });
    expect(await write.json()).toEqual({ ok: false, uncertain: false });
    const stored = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run.runId));
    expect(stored?.status).toBe('failed');
    expect(stored?.outcome).toEqual({ code: 'tool_failed', stepId: 's3' });
    expect(stored?.pendingStepId).toBeUndefined();
    expect(stored?.trace).toEqual([
      { kind: 'tool', stepId: 's3', status: 'failed', text: 'Team is required.' },
    ]);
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
          disclosure: 3,
        });
        await expect(startRun(t, fixture, olderCapture)).rejects.toThrow('Run did not start');
      }
      const capture = await seedCapture(t, {
        orgId: fixture.seed.orgId,
        createdAt: Date.now() + 1_000,
        status: 'processed',
        disclosure: 4,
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

      const { fetchMock, calls } = mockFetch({ frames: [], destructiveWrite: workspaceWrite });
      vi.stubGlobal('fetch', fetchMock);

      const model = await broker(t, run.runId, run.permit, { op: 'model', input: {} });
      expect(model.status).toBe(403);

      const judge = await broker(t, run.runId, run.permit, {
        op: 'judge',
        input: { stepId: 's1', instruction: 'Continue?', text: 'A recording.', context: '' },
      });
      expect(await judge.json()).toEqual({ ok: true, decision: { decision: true, reason: 'ok' } });
      const judgeRequest = calls.find(({ url }) => url === 'https://api.openai.com/v1/responses');
      expect(judgeRequest?.body).not.toHaveProperty('temperature');
      const secondJudge = await broker(t, run.runId, run.permit, {
        op: 'judge',
        input: { stepId: 's1', instruction: 'Continue?', text: 'A recording.', context: '' },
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
      const stored = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run.runId));
      expect(stored?.trace).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'judge',
            stepId: 's1',
            status: 'ok',
            decision: true,
            reason: 'ok',
          }),
          { kind: 'tool', stepId: 's0', status: 'ok', text: 'ok' },
          { kind: 'tool', stepId: 's3', status: 'ok', text: 'ok' },
        ]),
      );
    },
  );

  test('judge pulls recorded interactions and selected screenshots on demand', async () => {
    const t = newTest();
    const fixture = await enabledFixture(t, false);
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
      status: 'processed',
      disclosure: 4,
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
    const sessionContext = {
      schemaVersion: 1,
      durationMs: 12_000,
      page: { initialUrl: 'https://app.example.test/settings', title: 'Settings' },
      environment: [],
      context: [],
      notes: [],
      limitations: [],
      actions: [
        {
          seq: 1,
          atMs: 1_500,
          kind: 'click',
          action: 'Clicked button “Save”',
          target: { role: 'button', label: 'Save', selector: '#save' },
          frameIndexes: [1],
        },
      ],
      narration: [],
      annotations: [],
      frames: [
        {
          index: 1,
          timestampMs: 1_500,
          caption: 'Clicked Save',
          transcript: 'The save button does nothing.',
        },
      ],
    };
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const markdown =
      `## Summary\n\nThe save button does nothing.\n\n**Steps**\n\n1. Open settings.\n\n${'Additional recorded detail. '.repeat(20)}`.trim();
    let providerCalls = 0;
    const { fetchMock, calls } = mockFetch({
      frames: [{ index: 1, caption: 'Clicked Save', transcript: 'The save button does nothing.' }],
      sessionContext,
      frameBytes: png,
      provider: () => {
        const callIndex = providerCalls++;
        if (callIndex === 0) {
          return Response.json({
            status: 'completed',
            output: [
              {
                type: 'reasoning',
                id: 'rs_1',
                encrypted_content: 'opaque-reasoning',
                summary: [],
              },
              {
                type: 'function_call',
                id: 'fc_1',
                call_id: 'call_ctx_1',
                name: 'session_context',
                arguments: JSON.stringify({
                  section: 'actions',
                  offset: 0,
                  limit: 10,
                }),
              },
            ],
          });
        }
        if (callIndex === 1) {
          return Response.json({
            status: 'completed',
            output: [
              {
                type: 'function_call',
                id: 'fc_2',
                call_id: 'call_img_1',
                name: 'session_frame',
                arguments: JSON.stringify({ index: 1 }),
              },
            ],
          });
        }
        return Response.json({
          status: 'completed',
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify({ decision: true, reason: markdown }),
                },
              ],
            },
          ],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    const response = await broker(t, run.runId, run.permit, {
      op: 'judge',
      input: {
        stepId: 's1',
        instruction: 'Draft the issue details.',
        text: 'A recording.',
        context: '',
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      decision: { decision: true, reason: markdown },
    });
    const providerRequests = calls.filter(
      ({ url }) => url === 'https://api.openai.com/v1/responses',
    );
    expect(providerRequests).toHaveLength(3);
    expect(JSON.stringify(providerRequests[0]?.body)).toContain('session_context');
    expect(JSON.stringify(providerRequests[0]?.body)).toContain('session_frame');
    expect(JSON.stringify(providerRequests[0]?.body)).toContain('"instructions"');
    expect(JSON.stringify(providerRequests[0]?.body)).not.toContain('"messages"');
    const thirdRequest = JSON.stringify(providerRequests[2]?.body);
    expect(thirdRequest).toContain('encrypted_content');
    expect(thirdRequest).toContain('Clicked button');
    expect(thirdRequest).toContain('data:image/png;base64,');
    expect(
      calls.some(({ url }) => url === `${ARTIFACT_ORIGIN}/recordings/${capture.sessionId}/context`),
    ).toBe(true);
    expect(calls.some(({ url }) => url.endsWith('/frames/1'))).toBe(true);
    const stored = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run.runId));
    expect(stored?.trace).toEqual([
      expect.objectContaining({
        kind: 'judge',
        stepId: 's1',
        status: 'ok',
        decision: true,
        reason: markdown,
      }),
    ]);
  });

  test('agent step chooses an approved tool, resolves a frame token, and returns text', async () => {
    const t = newTest();
    const fixture = await setupConnections(t, 'agent-step');
    const plan: WorkflowPlan = {
      version: 1,
      start: 's0',
      steps: [
        {
          id: 's0',
          type: 'agent',
          connectionId: fixture.modelId,
          instruction: 'Select the relevant screenshot filename and create a note with it.',
          contextStepId: null,
          tools: [
            { connectionId: fixture.toolId, toolName: 'lookup', mode: 'read' },
            { connectionId: fixture.toolId, toolName: 'create_note', mode: 'write' },
          ],
          next: 's1',
        },
        { id: 's1', type: 'stop', outcome: 'completed', reason: 'Done.' },
      ],
    };
    await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan,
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
      disclosure: 4,
    });
    const run = await startRun(t, fixture, capture);
    await expect(
      t.mutation(internal.sessionAutomation.grant, {
        runId: run.runId,
        permitHash: await automationDigest(run.permit),
        tools: ['agent.s0.0', 'agent.s0.1'],
        modes: { 'agent.s0.0': 'read', 'agent.s0.1': 'write' },
      }),
    ).resolves.toBe(true);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    let providerCalls = 0;
    const { fetchMock, calls } = mockFetch({
      frames: [{ index: 1, caption: 'Clicked Save', transcript: 'Save failed.' }],
      sessionContext: {
        schemaVersion: 1,
        durationMs: 2_000,
        page: { initialUrl: 'https://app.example.test', title: 'Settings' },
        environment: [],
        context: [],
        notes: [],
        limitations: [],
        actions: [],
        narration: [],
        annotations: [],
        frames: [{ index: 1, timestampMs: 1_000, caption: 'Clicked Save', transcript: '' }],
      },
      frameBytes: png,
      provider: () => {
        const index = providerCalls++;
        if (index === 0) {
          return Response.json({
            status: 'completed',
            output: [
              {
                type: 'function_call',
                call_id: 'call_write_1',
                name: 'agent_tool_2',
                arguments: JSON.stringify({
                  title: 'Save failed',
                  body: 'Attached $frame:1:filename',
                }),
              },
            ],
          });
        }
        return Response.json({
          status: 'completed',
          output: [
            {
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'Created note with frame-01.png.' }],
            },
          ],
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    const response = await broker(t, run.runId, run.permit, {
      op: 'agent',
      input: {
        stepId: 's0',
        text: 'The user clicked Save and it failed.',
        context: '',
      },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      text: 'Created note with frame-01.png.',
    });
    const providerRequests = calls.filter(
      ({ url }) => url === 'https://api.openai.com/v1/responses',
    );
    expect(providerRequests).toHaveLength(2);
    expect(JSON.stringify(providerRequests[0]?.body)).toContain('agent_tool_1');
    expect(JSON.stringify(providerRequests[0]?.body)).toContain('agent_tool_2');
    expect(JSON.stringify(providerRequests[0]?.body)).toContain('session_frame');
    const toolCalls = calls.filter(({ url, body }) => {
      if (url !== MCP_URL) return false;
      return (body as { method?: string } | undefined)?.method === 'tools/call';
    });
    expect(toolCalls).toHaveLength(1);
    expect(JSON.stringify(toolCalls[0]?.body)).toContain('frame-01.png');
    expect(JSON.stringify(toolCalls[0]?.body)).not.toContain('$frame:');
    const stored = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run.runId));
    expect(stored?.modelCalls).toBe(2);
    expect(stored?.toolCalls).toBe(1);
    expect(stored?.trace).toEqual([
      { kind: 'tool', stepId: 's0', status: 'ok', text: 'ok' },
      { kind: 'agent', stepId: 's0', status: 'ok', text: 'Created note with frame-01.png.' },
    ]);
  });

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

  test('deletes one automation with its activation and runs without touching another', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-delete');
    const target = await createNamed(t, fixture, 'Delete target');
    const keep = await createNamed(t, fixture, 'Keep target');
    await enableNamed(t, fixture, target.id, target.revision);

    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', target.id))
        .unique(),
    );
    expect(activation).not.toBeNull();
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 1_000,
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });

    const targetRuns = await runsForAutomation(t, target.id);
    expect(targetRuns).toHaveLength(1);
    const runId = targetRuns[0]!._id;
    const permit = crypto.randomUUID();
    expect(
      await t.mutation(internal.sessionAutomation.start, {
        runId,
        permitHash: await automationDigest(permit),
      }),
    ).not.toBeNull();
    expect(
      await t.mutation(internal.sessionAutomation.grant, {
        runId,
        permitHash: await automationDigest(permit),
        tools: ['step.s0', 'step.s3'],
        modes: { 'step.s0': 'read', 'step.s3': 'write' },
      }),
    ).toBe(true);
    expect(await (await broker(t, runId, permit, { op: 'live' })).json()).toEqual({ ok: true });

    expect(
      await fixture.caller.mutation(api.sessionAutomation.remove, {
        expectedOrgId: fixture.seed.orgId,
        automationId: target.id,
      }),
    ).toEqual({ removed: true });

    expect(await namedDetail(t, fixture, target.id)).toBeNull();
    expect(await t.run(async (ctx) => ctx.db.get('sessionAutomations', target.id))).toBeNull();
    expect(
      await t.run(async (ctx) =>
        ctx.db
          .query('sessionAutomationActivations')
          .withIndex('by_automation', (q) => q.eq('automationId', target.id))
          .collect(),
      ),
    ).toEqual([]);
    expect(await runsForAutomation(t, target.id)).toEqual([]);
    expect(await (await broker(t, runId, permit, { op: 'live' })).json()).toEqual({ ok: false });
    expect(await namedDetail(t, fixture, keep.id)).toMatchObject({ name: 'Keep target' });
    expect(
      (
        await fixture.caller.query(api.sessionAutomation.list, {
          expectedOrgId: fixture.seed.orgId,
        })
      )?.automations.map((entry) => entry.name),
    ).toEqual(['Keep target']);

    const laterCapture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 2_000,
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: laterCapture.sessionId,
      status: 'processed',
    });
    expect(await runsFor(t, fixture.workspaceId)).toEqual([]);

    await expect(
      fixture.caller.mutation(api.sessionAutomation.remove, {
        expectedOrgId: fixture.seed.orgId,
        automationId: target.id,
      }),
    ).rejects.toMatchObject({ data: { code: 'automation_not_found' } });
  });

  test('deletes an unnamed legacy singleton with its legacy activation and runs', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-delete-legacy');
    const saved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      prompt: PROMPT,
      plan: fixture.plan,
    });
    const detail = await namedDetail(t, fixture, saved.id);
    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      revision: saved.revision,
      expectedActiveRevision: null,
      approvalToken: detail!.planPreview!.approvalToken,
    });
    const activation = await t.run(async (ctx) => {
      const row = await ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
        .unique();
      await ctx.db.patch('sessionAutomationActivations', row!._id, { automationId: undefined });
      return { ...row!, automationId: undefined };
    });
    expect(activation.automationId).toBeUndefined();
    const capture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation.enabledAt + 1_000,
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: capture.sessionId,
      status: 'processed',
    });
    const legacyRuns = await runsFor(t, fixture.workspaceId);
    expect(legacyRuns).toHaveLength(1);
    await t.run(async (ctx) =>
      ctx.db.patch('sessionAutomationRuns', legacyRuns[0]!._id, { automationId: undefined }),
    );

    expect(
      await fixture.caller.mutation(api.sessionAutomation.remove, {
        expectedOrgId: fixture.seed.orgId,
        automationId: saved.id,
      }),
    ).toEqual({ removed: true });
    expect(await namedDetail(t, fixture, saved.id)).toBeNull();
    expect(
      await t.run(async (ctx) =>
        ctx.db
          .query('sessionAutomationActivations')
          .withIndex('by_workspace', (q) => q.eq('workspaceId', fixture.workspaceId))
          .collect(),
      ),
    ).toEqual([]);
    expect(await runsFor(t, fixture.workspaceId)).toEqual([]);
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
    await expect(
      other.caller.mutation(api.sessionAutomation.remove, {
        expectedOrgId: other.seed.orgId,
        automationId: owned.id,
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

  test('creates and saves targeted drafts, clears or preserves targets, and rejects foreign sites', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-site-crud');
    const siteA = await seedEmbed(t, fixture.workspaceId, {
      name: 'Site A',
      origin: 'https://site-a.example.test',
    });
    const siteB = await seedEmbed(t, fixture.workspaceId, {
      name: 'Site B',
      origin: 'https://site-b.example.test',
    });
    const removed = await seedEmbed(t, fixture.workspaceId, {
      name: 'Removed site',
      origin: 'https://removed.example.test',
    });
    await t.run(async (ctx) => ctx.db.delete('embeds', removed));
    const other = await setupPlan(t, 'named-site-crud-other');
    const otherSite = await seedEmbed(t, other.workspaceId, {
      name: 'Other tenant site',
      origin: 'https://other-tenant.example.test',
    });

    const targeted = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Targeted automation',
      prompt: PROMPT,
      plan: fixture.plan,
      embedId: siteA,
    });
    expect(targeted.embedId).toBe(siteA);
    expect(targeted.planPreview?.approvalToken).toBeTruthy();
    expect(targeted).not.toHaveProperty('activeEmbedId');
    let detail = await namedDetail(t, fixture, targeted.id);
    expect(detail?.draft.embedId).toBe(siteA);
    let list = await fixture.caller.query(api.sessionAutomation.list, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(list?.automations.find((entry) => entry.id === targeted.id)).toMatchObject({
      embedId: siteA,
    });
    expect(list?.automations.find((entry) => entry.id === targeted.id)).not.toHaveProperty(
      'activeEmbedId',
    );

    const preserved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: targeted.id,
      revision: targeted.revision,
      plan: fixture.plan,
    });
    expect(preserved.revision).toBe(2);
    expect(preserved.embedId).toBe(siteA);
    expect(await t.run(async (ctx) => ctx.db.get('sessionAutomations', targeted.id))).toMatchObject(
      { embedId: siteA, revision: 2 },
    );

    const cleared = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: targeted.id,
      revision: preserved.revision,
      plan: fixture.plan,
      embedId: null,
    });
    expect(cleared.revision).toBe(3);
    expect(cleared).not.toHaveProperty('embedId');
    expect(
      await t.run(async (ctx) => await ctx.db.get('sessionAutomations', targeted.id)),
    ).not.toHaveProperty('embedId');
    detail = await namedDetail(t, fixture, targeted.id);
    expect(detail?.draft).not.toHaveProperty('embedId');
    list = await fixture.caller.query(api.sessionAutomation.list, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(list?.automations.find((entry) => entry.id === targeted.id)).not.toHaveProperty(
      'embedId',
    );

    const retargeted = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: targeted.id,
      revision: cleared.revision,
      plan: fixture.plan,
      embedId: siteB,
    });
    expect(retargeted.revision).toBe(4);
    expect(retargeted.embedId).toBe(siteB);
    detail = await namedDetail(t, fixture, targeted.id);
    expect(detail?.draft.embedId).toBe(siteB);

    const untargeted = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'All sites automation',
      prompt: PROMPT,
      plan: fixture.plan,
      embedId: null,
    });
    expect(untargeted).not.toHaveProperty('embedId');
    expect(untargeted.planPreview?.approvalToken).toBeTruthy();

    await expect(
      fixture.caller.mutation(api.sessionAutomation.save, {
        expectedOrgId: fixture.seed.orgId,
        automationId: targeted.id,
        revision: retargeted.revision,
        plan: fixture.plan,
        embedId: otherSite,
      }),
    ).rejects.toMatchObject({ data: { code: 'not_found' } });
    await expect(
      fixture.caller.mutation(api.sessionAutomation.save, {
        expectedOrgId: fixture.seed.orgId,
        automationId: targeted.id,
        revision: retargeted.revision,
        plan: fixture.plan,
        embedId: removed,
      }),
    ).rejects.toMatchObject({ data: { code: 'not_found' } });
    await expect(
      fixture.caller.mutation(api.sessionAutomation.createDraft, {
        expectedOrgId: fixture.seed.orgId,
        name: 'Foreign site draft',
        prompt: PROMPT,
        plan: fixture.plan,
        embedId: otherSite,
      }),
    ).rejects.toMatchObject({ data: { code: 'not_found' } });
    await expect(
      fixture.caller.mutation(api.sessionAutomation.createDraft, {
        expectedOrgId: fixture.seed.orgId,
        name: 'Removed site draft',
        prompt: PROMPT,
        plan: fixture.plan,
        embedId: removed,
      }),
    ).rejects.toMatchObject({ data: { code: 'not_found' } });
    const unchanged = await t.run(async (ctx) => ctx.db.get('sessionAutomations', targeted.id));
    expect(unchanged?.revision).toBe(4);
    expect(unchanged?.embedId).toBe(siteB);
  });

  test('binds approval tokens to the site target and requires fresh approval after retargeting', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-site-approval');
    const siteA = await seedEmbed(t, fixture.workspaceId, {
      name: 'Approval site A',
      origin: 'https://approval-a.example.test',
    });
    const siteB = await seedEmbed(t, fixture.workspaceId, {
      name: 'Approval site B',
      origin: 'https://approval-b.example.test',
    });
    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Site-bound approval',
      prompt: PROMPT,
      plan: fixture.plan,
      embedId: siteA,
    });
    const draftDetail = await namedDetail(t, fixture, draft.id);
    const firstToken = draftDetail!.planPreview!.approvalToken;
    expect(firstToken.startsWith('p3.')).toBe(true);

    const saved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: draft.id,
      revision: draft.revision,
      plan: fixture.plan,
      embedId: siteB,
    });
    expect(saved.revision).toBe(2);
    const secondToken = saved.planPreview!.approvalToken;
    expect(secondToken).not.toBe(firstToken);

    await expect(
      fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        automationId: draft.id,
        revision: saved.revision,
        expectedActiveRevision: null,
        approvalToken: firstToken,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_conflict' } });
    await expect(
      fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        automationId: draft.id,
        revision: draft.revision,
        expectedActiveRevision: null,
        approvalToken: firstToken,
      }),
    ).rejects.toMatchObject({ data: { code: 'workflow_conflict' } });
    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      automationId: draft.id,
      revision: saved.revision,
      expectedActiveRevision: null,
      approvalToken: secondToken,
    });
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', draft.id))
        .unique(),
    );
    expect(activation?.embedId).toBe(siteB);

    const base = {
      orgId: fixture.seed.orgId,
      workspaceId: fixture.workspaceId as string,
      automationId: draft.id as string,
      revision: 2,
      planDigest: 'digest',
      embedId: siteB as string,
      connections: [],
    };
    const token = await mintWorkflowPlanApproval(base);
    expect(token?.startsWith('p3.')).toBe(true);
    expect(await verifyWorkflowPlanApproval(token!, base)).toBe(true);
    expect(await verifyWorkflowPlanApproval(token!, { ...base, embedId: siteA })).toBe(false);
    expect(await verifyWorkflowPlanApproval(token!, { ...base, embedId: null })).toBe(false);

    const modelConnection = {
      id: fixture.modelId as string,
      role: 'model' as const,
      scope: 'openai',
      updatedAt: 1,
      credentialIv: 'iv',
      model: 'gpt-6-luna',
    };
    const modelToken = await mintWorkflowPlanApproval({
      ...base,
      connections: [modelConnection],
    });
    expect(
      await verifyWorkflowPlanApproval(modelToken!, { ...base, connections: [modelConnection] }),
    ).toBe(true);
    expect(
      await verifyWorkflowPlanApproval(modelToken!, {
        ...base,
        connections: [{ ...modelConnection, model: 'gpt-6.2-sol' }],
      }),
    ).toBe(false);
  });

  test('keeps the active site snapshot until a new revision is explicitly enabled', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-site-snapshot');
    const siteA = await seedEmbed(t, fixture.workspaceId, {
      name: 'Snapshot site A',
      origin: 'https://snapshot-a.example.test',
    });
    const siteB = await seedEmbed(t, fixture.workspaceId, {
      name: 'Snapshot site B',
      origin: 'https://snapshot-b.example.test',
    });
    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Active site snapshot',
      prompt: PROMPT,
      plan: fixture.plan,
      embedId: siteA,
    });
    await enableNamed(t, fixture, draft.id, draft.revision);
    let detail = await namedDetail(t, fixture, draft.id);
    expect(detail).toMatchObject({ activeRevision: 1, activeEmbedId: siteA, ready: true });
    expect(detail?.draft.embedId).toBe(siteA);
    let list = await fixture.caller.query(api.sessionAutomation.list, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(list?.automations.find((entry) => entry.id === draft.id)).toMatchObject({
      embedId: siteA,
      activeEmbedId: siteA,
      ready: true,
    });
    let activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', draft.id))
        .unique(),
    );
    expect(activation?.embedId).toBe(siteA);

    const saved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      automationId: draft.id,
      revision: 1,
      plan: fixture.plan,
      embedId: siteB,
    });
    expect(saved.revision).toBe(2);
    expect(saved.embedId).toBe(siteB);
    activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', draft.id))
        .unique(),
    );
    expect(activation?.embedId).toBe(siteA);
    expect(activation?.revision).toBe(1);
    detail = await namedDetail(t, fixture, draft.id);
    expect(detail).toMatchObject({ activeRevision: 1, activeEmbedId: siteA });
    expect(detail?.draft.embedId).toBe(siteB);

    await fixture.caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: fixture.seed.orgId,
      automationId: draft.id,
      revision: 2,
      expectedActiveRevision: 1,
      approvalToken: saved.planPreview!.approvalToken,
    });
    detail = await namedDetail(t, fixture, draft.id);
    expect(detail).toMatchObject({ activeRevision: 2, activeEmbedId: siteB, ready: true });
    expect(detail?.draft.embedId).toBe(siteB);
    activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', draft.id))
        .unique(),
    );
    expect(activation?.embedId).toBe(siteB);
    expect(activation?.revision).toBe(2);
  });

  test('dispatches targeted automations only for captures from the exact live site', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-site-dispatch');
    const siteA = await seedEmbed(t, fixture.workspaceId, {
      name: 'Dispatch site A',
      origin: 'https://dispatch-a.example.test',
    });
    const siteB = await seedEmbed(t, fixture.workspaceId, {
      name: 'Dispatch site B',
      origin: 'https://dispatch-b.example.test',
    });
    const targeted = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Targeted automation',
      prompt: PROMPT,
      plan: fixture.plan,
      embedId: siteA,
    });
    const allSites = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'All sites automation',
      prompt: PROMPT,
      plan: fixture.plan,
    });
    await enableNamed(t, fixture, targeted.id, targeted.revision);
    await enableNamed(t, fixture, allSites.id, allSites.revision);
    const enabledAt = await t.run(async (ctx) => {
      const targetedActivation = await ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', targeted.id))
        .unique();
      const allActivation = await ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', allSites.id))
        .unique();
      return Math.max(targetedActivation!.enabledAt, allActivation!.enabledAt);
    });
    const process = (capture: { sessionId: string }) =>
      t.mutation(internal.captureUploads.recordProcessingOutcome, {
        orgId: fixture.seed.orgId,
        sessionId: capture.sessionId,
        status: 'processed',
      });

    const fromA = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: enabledAt + 1_000,
      embedId: siteA,
    });
    await process(fromA);
    let runs = await runsFor(t, fixture.workspaceId);
    expect(runs.map((run) => run.automationId).sort()).toEqual([targeted.id, allSites.id].sort());

    const fromB = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: enabledAt + 2_000,
      embedId: siteB,
    });
    await process(fromB);
    const noSite = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: enabledAt + 3_000,
    });
    await process(noSite);

    runs = await runsFor(t, fixture.workspaceId);
    expect(runs.filter((run) => run.captureId === fromB.id).map((run) => run.automationId)).toEqual(
      [allSites.id],
    );
    expect(
      runs.filter((run) => run.captureId === noSite.id).map((run) => run.automationId),
    ).toEqual([allSites.id]);
    expect(
      runs.filter((run) => run.automationId === targeted.id).map((run) => run.captureId),
    ).toEqual([fromA.id]);
    expect(
      runs
        .filter((run) => run.automationId === allSites.id)
        .map((run) => run.captureId)
        .sort(),
    ).toEqual([fromA.id, fromB.id, noSite.id].sort());
  });

  test('fails closed when a targeted site is deleted for readiness, preview, dispatch, and live runs', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'named-site-deleted');
    const siteA = await seedEmbed(t, fixture.workspaceId, {
      name: 'Deleted target site',
      origin: 'https://deleted-target.example.test',
    });
    const draft = await fixture.caller.mutation(api.sessionAutomation.createDraft, {
      expectedOrgId: fixture.seed.orgId,
      name: 'Deleted target automation',
      prompt: PROMPT,
      plan: fixture.plan,
      embedId: siteA,
    });
    let detail = await namedDetail(t, fixture, draft.id);
    expect(detail?.draft.embedId).toBe(siteA);
    expect(detail?.planPreview?.approvalToken).toBeTruthy();
    expect(detail?.ready).toBe(false);
    await enableNamed(t, fixture, draft.id, draft.revision);
    detail = await namedDetail(t, fixture, draft.id);
    expect(detail).toMatchObject({ activeRevision: 1, activeEmbedId: siteA, ready: true });
    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_automation', (q) => q.eq('automationId', draft.id))
        .unique(),
    );
    expect(activation?.embedId).toBe(siteA);
    const enabledAt = activation!.enabledAt;

    const firstCapture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: enabledAt + 1_000,
      embedId: siteA,
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: firstCapture.sessionId,
      status: 'processed',
    });
    let runs = await runsFor(t, fixture.workspaceId);
    expect(runs).toHaveLength(1);
    const runningRunId = runs[0]!._id;
    const runningPermit = crypto.randomUUID();
    const runningPermitHash = await automationDigest(runningPermit);
    expect(
      await t.mutation(internal.sessionAutomation.start, {
        runId: runningRunId,
        permitHash: runningPermitHash,
      }),
    ).not.toBeNull();
    expect(
      await t.mutation(internal.sessionAutomation.grant, {
        runId: runningRunId,
        permitHash: runningPermitHash,
        tools: ['step.s0', 'step.s3'],
        modes: { 'step.s0': 'read', 'step.s3': 'write' },
      }),
    ).toBe(true);
    expect(await (await broker(t, runningRunId, runningPermit, { op: 'live' })).json()).toEqual({
      ok: true,
    });

    const secondCapture = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: enabledAt + 2_000,
      embedId: siteA,
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: secondCapture.sessionId,
      status: 'processed',
    });
    runs = await runsFor(t, fixture.workspaceId);
    expect(runs).toHaveLength(2);
    const queuedRunId = runs.find((run) => run.status === 'queued')!._id;

    await fixture.caller.mutation(api.embeds.remove, {
      id: siteA,
      expectedOrgId: fixture.seed.orgId,
    });
    detail = await namedDetail(t, fixture, draft.id);
    expect(detail?.draft.embedId).toBe(siteA);
    expect(detail?.activeEmbedId).toBe(siteA);
    expect(detail?.ready).toBe(false);
    expect(detail?.planPreview).toBeUndefined();
    const list = await fixture.caller.query(api.sessionAutomation.list, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(list?.automations.find((entry) => entry.id === draft.id)).toMatchObject({
      embedId: siteA,
      activeEmbedId: siteA,
      ready: false,
    });

    expect(await (await broker(t, runningRunId, runningPermit, { op: 'live' })).json()).toEqual({
      ok: false,
    });
    const queuedPermit = crypto.randomUUID();
    expect(
      await t.mutation(internal.sessionAutomation.start, {
        runId: queuedRunId,
        permitHash: await automationDigest(queuedPermit),
      }),
    ).toBeNull();
    expect(
      await t.run(async (ctx) => (await ctx.db.get('sessionAutomationRuns', queuedRunId))?.status),
    ).toBe('stopped');

    const afterDelete = await seedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: enabledAt + 3_000,
      embedId: siteA,
    });
    await t.mutation(internal.captureUploads.recordProcessingOutcome, {
      orgId: fixture.seed.orgId,
      sessionId: afterDelete.sessionId,
      status: 'processed',
    });
    expect(await runsFor(t, fixture.workspaceId)).toHaveLength(2);
  });

  test('omits overview and save previews for a removed target and clears only on explicit null', async () => {
    const t = newTest();
    const fixture = await setupPlan(t, 'site-overview-removed');
    const siteA = await seedEmbed(t, fixture.workspaceId, {
      name: 'Overview target site',
      origin: 'https://overview-target.example.test',
    });
    const saved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 0,
      plan: fixture.plan,
      embedId: siteA,
    });
    expect(saved.revision).toBe(1);
    expect(saved.embedId).toBe(siteA);
    expect(saved.planPreview?.approvalToken).toBeTruthy();
    let overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(overview?.draft.embedId).toBe(siteA);
    expect(overview?.planPreview?.approvalToken).toBeTruthy();

    await fixture.caller.mutation(api.embeds.remove, {
      id: siteA,
      expectedOrgId: fixture.seed.orgId,
    });
    overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(overview?.draft.embedId).toBe(siteA);
    expect(overview?.planPreview).toBeUndefined();
    await expect(
      fixture.caller.mutation(api.sessionAutomation.enable, {
        expectedOrgId: fixture.seed.orgId,
        revision: 1,
        expectedActiveRevision: null,
        approvalToken: saved.planPreview!.approvalToken,
      }),
    ).rejects.toMatchObject({ data: { code: 'not_found' } });

    const preserved = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 1,
      plan: fixture.plan,
    });
    expect(preserved.revision).toBe(2);
    expect(preserved.embedId).toBe(siteA);
    expect(preserved.planPreview).toBeUndefined();
    const cleared = await fixture.caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: fixture.seed.orgId,
      revision: 2,
      plan: fixture.plan,
      embedId: null,
    });
    expect(cleared.revision).toBe(3);
    expect(cleared).not.toHaveProperty('embedId');
    expect(cleared.planPreview?.approvalToken).toBeTruthy();
    overview = await fixture.caller.query(api.sessionAutomation.overview, {
      expectedOrgId: fixture.seed.orgId,
    });
    expect(overview?.draft).not.toHaveProperty('embedId');
    expect(overview?.planPreview?.approvalToken).toBeTruthy();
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
