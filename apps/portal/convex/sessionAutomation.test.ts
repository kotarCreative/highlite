import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import type { UserIdentity } from 'convex/server';
import type { GenericId as Id } from 'convex/values';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { api, components, internal } from './_generated/api';
import betterAuthSchema from './betterAuth/schema';
import schema from './schema';
import { AUTOMATION_BROKER_PATH, automationDigest, toolAlias } from './lib/automationExecutor';
import {
  REVIEWED_ISSUE_ACTION,
  reviewedIssueArgs,
  signReviewedIssueGrant,
} from './lib/reviewedActionPlan';
import {
  REVIEWED_ISSUE_ACTION_VERSION,
  REVIEWED_ISSUE_GRANT_VERSION,
  REVIEWED_ISSUE_TOOL_NAME,
} from './lib/reviewedIssue';
import { automationActionsUrl } from './sessionAutomationAction';
import {
  INTEGRATION_SECRET_KEY_ENV,
  encryptIntegrationSecret,
  integrationSecretAad,
  loadIntegrationSecretKey,
} from './lib/integrationSecrets';
import { MCP_CUSTOM_PROVIDER_ID, MCP_OAUTH_PROVIDER_ID, MCP_SERVERS_ENV } from './lib/mcp';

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
const MCP_URL = 'https://mcp.example.test/mcp';
const OAUTH_TOKEN_URL = 'https://auth.example.test/oauth/token';
const OAUTH_ACCESS_TOKEN = 'oauth-access-token-that-must-never-leak';
const OAUTH_CLIENT_SECRET = 'oauth-client-secret-that-must-never-leak';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const PROMPT = 'File a ticket only if the recording shows a reproducible bug.';
const RECORDING_CAPTION = 'The user changed a setting and the value reverted.';

const MCP_ALLOWLIST = [
  {
    id: 'reviewed',
    label: 'Reviewed actions',
    url: MCP_URL,
    tools: [
      { name: 'create_note', mode: 'automatic' },
      { name: 'lookup', mode: 'read' },
    ],
  },
] as const;

const ISSUE_URL = 'https://issues.example.test/mcp';
const ISSUE_DESTINATION = 'acme/issues';
const ISSUE_TOOL = 'create_issue';
const ISSUE_ALLOWLIST = [
  {
    id: 'issues',
    label: 'Issue tracker',
    url: ISSUE_URL,
    tools: [
      { name: ISSUE_TOOL, mode: 'automatic' },
      { name: 'lookup_issue', mode: 'read' },
    ],
    issueAction: { destination: ISSUE_DESTINATION, tool: ISSUE_TOOL },
  },
] as const;
const ISSUE_PROVIDER = 'mcp_issues';
const ISSUE_ALIAS = toolAlias(0, ISSUE_TOOL);

const CREATE_ALIAS = toolAlias(0, 'create_note');
const LOOKUP_ALIAS = toolAlias(0, 'lookup');
const UNEXPOSED_ALIAS = toolAlias(0, 'not_reviewed');
const MISSING_ALIAS = toolAlias(0, 'missing_tool');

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

type Fixture = {
  seed: SeededTenant;
  workspaceId: Id<'workspaces'>;
  activationId: Id<'sessionAutomationActivations'>;
  modelId: Id<'integrations'>;
  toolId: Id<'integrations'>;
  caller: ReturnType<typeof identityFor>;
};

type Capture = { id: Id<'captureUploads'>; sessionId: string };

type Run = { runId: Id<'sessionAutomationRuns'>; permit: string; permitHash: string };

async function seedTenant(
  t: Test,
  options: { slug: string; role?: string },
): Promise<SeededTenant> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const user = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'user',
        data: {
          name: options.slug,
          email: `${options.slug}@example.test`,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    const organization = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'organization',
        data: { name: options.slug, slug: options.slug, createdAt: now },
      },
    });
    await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'member',
        data: {
          organizationId: organization._id,
          userId: user._id,
          role: options.role ?? 'admin',
          createdAt: now,
        },
      },
    });
    const session = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'session',
        data: {
          expiresAt: now + 60 * 60 * 1000,
          token: `token-${options.slug}-${now}`,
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

function stubAutomationEnv(orgId: string) {
  vi.stubEnv(INTEGRATION_SECRET_KEY_ENV, testKey());
  vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', SIGNING_SECRET);
  vi.stubEnv('HIGHLITE_CAPTURE_ORG_ID', orgId);
  vi.stubEnv('HIGHLITE_CAPTURE_PROCESSOR_TOKEN', PROCESSOR_TOKEN);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_ORIGIN', ARTIFACT_ORIGIN);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_TOKEN', ARTIFACT_TOKEN);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_ORG_ID', orgId);
  vi.stubEnv('HIGHLITE_AUTOMATION_EXECUTOR_URL', EXECUTOR_URL);
  vi.stubEnv('HIGHLITE_AUTOMATION_EXECUTOR_KEY', EXECUTOR_KEY);
  vi.stubEnv(MCP_SERVERS_ENV, JSON.stringify(MCP_ALLOWLIST));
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

/** Save and enable a revision the way an admin would, so the activation pin is real. */
async function setupAutomation(t: Test, slug = 'alpha'): Promise<Fixture> {
  const seed = await seedTenant(t, { slug });
  stubAutomationEnv(seed.orgId);
  const workspaceId = await seedWorkspace(t, seed.orgId);
  const modelId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: 'openai',
    config: { defaultModel: 'gpt-test', organization: 'openai-org-must-not-cross' },
    secret: { apiKey: MODEL_KEY },
  });
  const toolId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: 'mcp_reviewed',
    config: {},
    secret: { token: MCP_TOKEN },
  });
  const caller = identityFor(t, seed);
  await caller.mutation(api.sessionAutomation.save, {
    expectedOrgId: seed.orgId,
    revision: 0,
    prompt: PROMPT,
    modelId,
    toolIds: [toolId],
  });
  await caller.mutation(api.sessionAutomation.enable, {
    expectedOrgId: seed.orgId,
    revision: 1,
    expectedActiveRevision: null,
  });
  const activation = await t.run(async (ctx) =>
    ctx.db
      .query('sessionAutomationActivations')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
      .unique(),
  );
  if (activation === null) throw new Error('Activation was not created');
  return {
    seed,
    workspaceId,
    activationId: activation._id,
    modelId,
    toolId,
    caller,
  };
}

/** Save and enable a revision whose tool connection is a workspace-supplied MCP server. */
async function setupCustomAutomation(
  t: Test,
  options: { permission: 'read' | 'write' | 'admin'; maxWrites: string; slug: string },
): Promise<Fixture> {
  const seed = await seedTenant(t, { slug: options.slug });
  stubAutomationEnv(seed.orgId);
  const workspaceId = await seedWorkspace(t, seed.orgId);
  const modelId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: 'openai',
    config: { defaultModel: 'gpt-test' },
    secret: { apiKey: MODEL_KEY },
  });
  const toolId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: MCP_CUSTOM_PROVIDER_ID,
    config: {
      url: MCP_URL,
      permission: options.permission,
      maxWrites: options.maxWrites,
    },
    secret: { token: MCP_TOKEN },
  });
  const caller = identityFor(t, seed);
  await caller.mutation(api.sessionAutomation.save, {
    expectedOrgId: seed.orgId,
    revision: 0,
    prompt: PROMPT,
    modelId,
    toolIds: [toolId],
  });
  await caller.mutation(api.sessionAutomation.enable, {
    expectedOrgId: seed.orgId,
    revision: 1,
    expectedActiveRevision: null,
  });
  const activation = await t.run(async (ctx) =>
    ctx.db
      .query('sessionAutomationActivations')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
      .unique(),
  );
  if (activation === null) throw new Error('Activation was not created');
  return {
    seed,
    workspaceId,
    activationId: activation._id,
    modelId,
    toolId,
    caller,
  };
}

async function setupOAuthAutomation(
  t: Test,
  options: { permission: 'read' | 'write' | 'admin'; maxWrites: string; slug: string },
): Promise<Fixture> {
  const seed = await seedTenant(t, { slug: options.slug });
  stubAutomationEnv(seed.orgId);
  const workspaceId = await seedWorkspace(t, seed.orgId);
  const modelId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: 'openai',
    config: { defaultModel: 'gpt-test' },
    secret: { apiKey: MODEL_KEY },
  });
  const toolId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: MCP_OAUTH_PROVIDER_ID,
    config: {
      url: MCP_URL,
      tokenUrl: OAUTH_TOKEN_URL,
      clientId: 'highlite-client',
      clientAuthMethod: 'basic',
      permission: options.permission,
      maxWrites: options.maxWrites,
    },
    secret: { clientSecret: OAUTH_CLIENT_SECRET },
  });
  const caller = identityFor(t, seed);
  await caller.mutation(api.sessionAutomation.save, {
    expectedOrgId: seed.orgId,
    revision: 0,
    prompt: PROMPT,
    modelId,
    toolIds: [toolId],
  });
  await caller.mutation(api.sessionAutomation.enable, {
    expectedOrgId: seed.orgId,
    revision: 1,
    expectedActiveRevision: null,
  });
  const activation = await t.run(async (ctx) =>
    ctx.db
      .query('sessionAutomationActivations')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
      .unique(),
  );
  if (activation === null) throw new Error('Activation was not created');
  return {
    seed,
    workspaceId,
    activationId: activation._id,
    modelId,
    toolId,
    caller,
  };
}

async function setupReviewedAutomation(
  t: Test,
  slug = 'reviewed-issue',
): Promise<Fixture & { approvalToken: string }> {
  const seed = await seedTenant(t, { slug });
  stubAutomationEnv(seed.orgId);
  vi.stubEnv(MCP_SERVERS_ENV, JSON.stringify(ISSUE_ALLOWLIST));
  const workspaceId = await seedWorkspace(t, seed.orgId);
  const toolId = await seedConnection(t, {
    workspaceId,
    orgId: seed.orgId,
    providerId: ISSUE_PROVIDER,
    config: {},
    secret: { token: MCP_TOKEN },
  });
  const caller = identityFor(t, seed);
  await caller.mutation(api.sessionAutomation.save, {
    expectedOrgId: seed.orgId,
    revision: 0,
    prompt: '',
    toolIds: [],
    connectionIds: [toolId],
    reviewedIssue: true,
  });
  const overview = await caller.query(api.sessionAutomation.overview, {
    expectedOrgId: seed.orgId,
  });
  const approvalToken = overview?.reviewedIssuePreview?.approvalToken;
  if (!approvalToken) throw new Error('Expected a reviewed issue approval token');
  await caller.mutation(api.sessionAutomation.enable, {
    expectedOrgId: seed.orgId,
    revision: 1,
    expectedActiveRevision: null,
    approvalToken,
  });
  const activation = await t.run(async (ctx) =>
    ctx.db
      .query('sessionAutomationActivations')
      .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
      .unique(),
  );
  if (activation === null) throw new Error('Activation was not created');
  return {
    seed,
    workspaceId,
    activationId: activation._id,
    modelId: toolId,
    toolId,
    caller,
    approvalToken,
  };
}

const ISSUE_TOOLS = [
  {
    name: ISSUE_TOOL,
    description: 'Create an issue',
    inputSchema: {
      type: 'object',
      properties: {
        destination: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
      },
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: 'lookup_issue',
    description: 'Look up an issue',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
  },
];

let captureCounter = 0;

function nextSessionId(): string {
  captureCounter += 1;
  return `cap_session_${captureCounter.toString().padStart(20, '0')}`;
}

function nextUploadId(): string {
  captureCounter += 1;
  return `00000000-0000-4000-8000-${captureCounter.toString(16).padStart(12, '0')}`;
}

async function seedQueuedCapture(
  t: Test,
  options: {
    orgId: string;
    createdAt: number;
    disclosure?: 1 | 2 | 3;
    expiresAt?: number;
  },
): Promise<Capture> {
  const sessionId = nextSessionId();
  const id = await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(
      new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], { type: 'application/zip' }),
    );
    return await ctx.db.insert('captureUploads', {
      orgId: options.orgId,
      uploadId: nextUploadId(),
      sessionId,
      status: 'queued',
      sizeBytes: 4,
      storageId,
      ...(options.disclosure === undefined ? {} : { workflowDisclosure: options.disclosure }),
      createdAt: options.createdAt,
      expiresAt: options.expiresAt ?? Date.now() + 60 * 60 * 1000,
    });
  });
  return { id, sessionId };
}

async function seedProcessedCapture(
  t: Test,
  options: { orgId: string; createdAt: number; disclosure?: 1 | 2 | 3 },
): Promise<Capture> {
  const sessionId = nextSessionId();
  const id = await t.run(
    async (ctx) =>
      await ctx.db.insert('captureUploads', {
        orgId: options.orgId,
        uploadId: nextUploadId(),
        sessionId,
        status: 'processed',
        sizeBytes: 4,
        workflowDisclosure: options.disclosure ?? 2,
        createdAt: options.createdAt,
        expiresAt: Date.now() + 60 * 60 * 1000,
      }),
  );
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

async function recordProcessed(
  t: Test,
  orgId: string,
  capture: Capture,
  status: 'processed' | 'failed' = 'processed',
) {
  return await t.mutation(internal.captureUploads.recordProcessingOutcome, {
    orgId,
    sessionId: capture.sessionId,
    status,
  });
}

/** Start a running run through the real internal transition with a known permit. */
async function startRun(t: Test, fixture: Fixture, capture: Capture): Promise<Run> {
  const runId = await t.run(
    async (ctx) =>
      await ctx.db.insert('sessionAutomationRuns', {
        workspaceId: fixture.workspaceId,
        activationId: fixture.activationId,
        captureId: capture.id,
        sessionId: capture.sessionId,
        status: 'queued',
        modelCalls: 0,
        toolCalls: 0,
        automaticAttempted: false,
        createdAt: Date.now(),
        expiresAt: Date.now() + 60 * 60 * 1000,
      }),
  );
  const permit = crypto.randomUUID();
  const permitHash = await automationDigest(permit);
  const started = await t.mutation(internal.sessionAutomation.start, { runId, permitHash });
  if (started === null) throw new Error('Run did not become live');
  return { runId, permit, permitHash };
}

function defaultToolMode(name: string): 'read' | 'write' | 'destructive' {
  return name.includes('create_note') ? 'write' : 'read';
}

async function grant(
  t: Test,
  run: Run,
  tools: string[],
  modes: Record<string, 'read' | 'write' | 'destructive'> = Object.fromEntries(
    tools.map((name) => [name, defaultToolMode(name)]),
  ),
) {
  expect(
    await t.mutation(internal.sessionAutomation.grant, {
      runId: run.runId,
      permitHash: run.permitHash,
      tools,
      modes,
    }),
  ).toBe(true);
}

async function runRow(t: Test, run: Run) {
  return await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run.runId));
}

async function broker(
  t: Test,
  run: Run,
  body: Record<string, unknown>,
  authorization: string | null = `Bearer ${EXECUTOR_KEY}`,
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authorization !== null) headers.Authorization = authorization;
  return await t.fetch(AUTOMATION_BROKER_PATH, {
    method: 'POST',
    headers,
    body: JSON.stringify({ runId: run.runId, permit: run.permit, ...body }),
  });
}

function recordingArtifact() {
  return {
    frames: [
      {
        index: 1,
        timestampMs: 1_000,
        caption: RECORDING_CAPTION,
        transcript: 'The setting is still wrong after a reload.',
      },
    ],
    transcriptAvailable: true,
  };
}

type FetchCall = { url: string; init?: RequestInit };

type FetchOptions = {
  executor?: () => Response;
  provider?: () => Response;
  onToolCall?: (name: string, args?: Record<string, unknown>) => void;
  mcpUrl?: string;
  mcpTools?: Array<Record<string, unknown>>;
  toolText?: string;
};

function automationFetch(options: FetchOptions = {}) {
  const calls: FetchCall[] = [];
  const mcpUrl = options.mcpUrl ?? MCP_URL;
  const mcpTools = options.mcpTools ?? [
    {
      name: 'create_note',
      description: 'Create a note',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: 'lookup',
      description: 'Look up a note',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    },
    {
      name: 'not_reviewed',
      description: 'Not exposed',
      inputSchema: { type: 'object' },
      annotations: { destructiveHint: true },
    },
  ];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    if (url === EXECUTOR_URL || url === automationActionsUrl(EXECUTOR_URL)) {
      return options.executor ? options.executor() : Response.json({ status: 'done' });
    }
    if (url.startsWith(ARTIFACT_ORIGIN)) {
      return Response.json(recordingArtifact(), {
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === OPENAI_URL) {
      return options.provider
        ? options.provider()
        : Response.json({
            choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
          });
    }
    if (url === OAUTH_TOKEN_URL) {
      return Response.json({
        access_token: OAUTH_ACCESS_TOKEN,
        token_type: 'Bearer',
        expires_in: 300,
      });
    }
    if (url === mcpUrl) {
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      const body =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as {
              id?: number;
              method?: string;
              params?: { name?: string; arguments?: Record<string, unknown> };
            })
          : {};
      if (body.method === 'initialize') {
        return Response.json(
          {
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'reviewed', version: '1.0.0' },
            },
          },
          { headers: { 'mcp-session-id': 'mcp-session-test' } },
        );
      }
      if (body.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (body.method === 'tools/list') {
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: { tools: mcpTools },
        });
      }
      if (body.method === 'tools/call') {
        const name = body.params?.name ?? '';
        options.onToolCall?.(name, body.params?.arguments);
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: { content: [{ type: 'text', text: options.toolText ?? 'Created EXAMPLE-1' }] },
        });
      }
      throw new Error(`Unexpected MCP request ${String(body.method)}`);
    }
    throw new Error(`Unexpected fetch ${url}`);
  });
  return { fetchMock, calls };
}

function methods(calls: FetchCall[], mcpUrl = MCP_URL): string[] {
  return calls.map(({ url, init }) => {
    if (url !== mcpUrl) return url;
    if (init?.method === 'DELETE') return 'DELETE';
    return typeof init?.body === 'string'
      ? ((JSON.parse(init.body) as { method?: string }).method ?? 'unknown')
      : 'unknown';
  });
}

function header(call: FetchCall | undefined, name: string): string | undefined {
  const headers = call?.init?.headers;
  if (headers === undefined) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const wanted = name.toLowerCase();
  const entries = Array.isArray(headers)
    ? headers
    : Object.entries(headers as Record<string, string>);
  for (const [key, value] of entries) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

beforeEach(() => {
  // Keep the scheduler's zero-delay action queued until a test explicitly runs
  // the internal action, so the assertion under test owns dispatch.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('processed capture lifecycle', () => {
  test('enqueues once for the first processed v2 capture and ignores legacy, unmarked, failed, and pre-activation rows', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const afterActivation =
      (await t.run(async (ctx) =>
        ctx.db.get('sessionAutomationActivations', fixture.activationId),
      ))!.enabledAt + 1_000;

    const current = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: afterActivation,
      disclosure: 2,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, current)).toBe(true);
    expect(await recordProcessed(t, fixture.seed.orgId, current)).toBe(true);

    const legacy = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: afterActivation,
      disclosure: 1,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, legacy)).toBe(true);

    const unmarked = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: afterActivation,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, unmarked)).toBe(true);

    const failed = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: afterActivation,
      disclosure: 2,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, failed, 'failed')).toBe(true);

    const preActivation = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: afterActivation - 2_000,
      disclosure: 2,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, preActivation)).toBe(true);

    const runs = await runsFor(t, fixture.workspaceId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      activationId: fixture.activationId,
      captureId: current.id,
      sessionId: current.sessionId,
      status: 'queued',
      modelCalls: 0,
      toolCalls: 0,
      automaticAttempted: false,
    });
    expect(runs[0]?.permitHash).toBeUndefined();
    expect(runs[0]?.allowedTools).toBeUndefined();
  });

  test('dispatches one isolated executor request without credentials and completes the run', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const capture = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
      disclosure: 2,
    });
    await recordProcessed(t, fixture.seed.orgId, capture);
    const [run] = await runsFor(t, fixture.workspaceId);
    if (run === undefined) throw new Error('Expected a queued run');

    const { fetchMock, calls } = automationFetch();
    vi.stubGlobal('fetch', fetchMock);

    await t.action(internal.sessionAutomationAction.run, { runId: run._id });

    const executorCalls = calls.filter(({ url }) => url === EXECUTOR_URL);
    expect(executorCalls).toHaveLength(1);
    const executorCall = executorCalls[0]!;
    expect(executorCall.init?.method).toBe('POST');
    expect(executorCall.init?.redirect).toBe('error');
    expect(header(executorCall, 'Authorization')).toBe(`Bearer ${EXECUTOR_KEY}`);
    const body = JSON.parse(String(executorCall.init?.body)) as {
      runId: string;
      permit: string;
      prompt: string;
      recordingText: string;
      model: Record<string, unknown>;
      tools: Array<Record<string, unknown>>;
    };

    expect(body.runId).toBe(run._id);
    expect(body.permit).toMatch(/^[a-f0-9-]{36}$/);
    expect(body.prompt).toBe(PROMPT);
    expect(body.recordingText).toContain(RECORDING_CAPTION);
    expect(body.model).toEqual({ providerId: 'openai', config: { defaultModel: 'gpt-test' } });
    expect(body.tools).toEqual([
      {
        name: CREATE_ALIAS,
        description: 'Create a note',
        inputSchema: { type: 'object' },
      },
      {
        name: LOOKUP_ALIAS,
        description: 'Look up a note',
        inputSchema: { type: 'object' },
      },
    ]);

    // The payload carries no credential, connection config, or deployment
    // secret. The executor key is the only credential, and it is a header.
    const serialized = JSON.stringify(body);
    for (const forbidden of [
      MODEL_KEY,
      MCP_TOKEN,
      EXECUTOR_KEY,
      SIGNING_SECRET,
      PROCESSOR_TOKEN,
      ARTIFACT_TOKEN,
      'openai-org-must-not-cross',
      'apiKey',
      'keyVersion',
      'ciphertext',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    // The processor artifact read uses its own credential, never the executor
    // key or the processor intake token.
    const artifactCalls = calls.filter(({ url }) => url.startsWith(ARTIFACT_ORIGIN));
    expect(artifactCalls).toHaveLength(1);
    expect(header(artifactCalls[0], 'Authorization')).toBe(`Bearer ${ARTIFACT_TOKEN}`);

    // The run discovered the reviewed tools but did not invoke any.
    expect(methods(calls)).not.toContain('tools/call');
    expect(
      header(
        calls.find(({ url }) => url === MCP_URL),
        'authorization',
      ),
    ).toBe(`Bearer ${MCP_TOKEN}`);

    const finished = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', run._id));
    expect(finished?.status).toBe('completed');
    expect(finished?.permitHash).toBeUndefined();
    expect(finished?.allowedTools).toBeUndefined();
    expect(finished?.pendingTool).toBeUndefined();
    expect(JSON.stringify(finished)).not.toContain(body.permit);
    expect(fetchMock).toHaveBeenCalled();
  });
});

describe('broker authorization', () => {
  test('rejects an unauthenticated caller or another run permit without contacting a provider or MCP', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [CREATE_ALIAS, LOOKUP_ALIAS]);

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('Broker must not call anything before authorization');
    });
    vi.stubGlobal('fetch', fetchMock);

    const missing = await broker(t, run, { op: 'live' }, null);
    expect(missing.status).toBe(401);
    const wrongKey = await broker(t, run, { op: 'live' }, `Bearer ${'X'.repeat(43)}`);
    expect(wrongKey.status).toBe(401);

    const foreign = { ...run, permit: crypto.randomUUID() };
    const live = await broker(t, foreign, { op: 'live' });
    expect(live.status).toBe(200);
    expect(await live.json()).toEqual({ ok: false });
    const model = await broker(t, foreign, { op: 'model', input: {} });
    expect(model.status).toBe(403);
    expect(await model.json()).toEqual({ error: 'not_available' });
    const tool = await broker(t, foreign, {
      op: 'tool',
      name: LOOKUP_ALIAS,
      args: {},
    });
    expect(tool.status).toBe(200);
    expect(await tool.json()).toEqual({ ok: false, uncertain: false });

    const malformed = await t.fetch(AUTOMATION_BROKER_PATH, {
      method: 'POST',
      headers: { Authorization: `Bearer ${EXECUTOR_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: run.runId, permit: 'not-a-permit', op: 'live' }),
    });
    expect(malformed.status).toBe(400);

    expect(fetchMock).not.toHaveBeenCalled();
    const stillRunning = await runRow(t, run);
    expect(stillRunning).toMatchObject({ status: 'running', modelCalls: 0, toolCalls: 0 });
    expect(stillRunning?.allowedTools).toEqual([CREATE_ALIAS, LOOKUP_ALIAS]);
  });

  test('reports a live run only for its own permit', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, []);

    const response = await broker(t, run, { op: 'live' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});

describe('broker per-run tool scope', () => {
  test('calls only granted, reviewed per-run names and permits one catalog write', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [CREATE_ALIAS, LOOKUP_ALIAS, UNEXPOSED_ALIAS, MISSING_ALIAS]);

    const toolCalls: string[] = [];
    const { fetchMock, calls } = automationFetch({
      onToolCall: (name) => toolCalls.push(name),
    });
    vi.stubGlobal('fetch', fetchMock);

    for (const [name, message] of [
      [toolAlias(0, 'totally_unknown'), 'ungranted'],
      [UNEXPOSED_ALIAS, 'not in the operator-reviewed allowlist'],
      [MISSING_ALIAS, 'not discovered from the server'],
    ] as const) {
      const rejected = await broker(t, run, { op: 'tool', name, args: { text: message } });
      expect(rejected.status).toBe(200);
      expect(await rejected.json()).toEqual({ ok: false, uncertain: false });
    }
    expect(toolCalls).toEqual([]);
    expect(methods(calls)).not.toContain('tools/call');

    const write = await broker(t, run, {
      op: 'tool',
      name: CREATE_ALIAS,
      args: { text: 'reproducible' },
    });
    expect(write.status).toBe(200);
    expect(await write.json()).toEqual({ ok: true, text: 'Created EXAMPLE-1' });
    expect(toolCalls).toEqual(['create_note']);
    expect(methods(calls).filter((method) => method === 'tools/call')).toHaveLength(1);

    const afterWrite = await runRow(t, run);
    expect(afterWrite).toMatchObject({
      status: 'running',
      toolCalls: 1,
      automaticAttempted: false,
    });
    expect(afterWrite?.permitHash).toBeDefined();
    expect(afterWrite?.allowedTools).toBeDefined();
    expect(afterWrite?.writeCounts).toEqual([{ connectionId: expect.anything(), count: 1 }]);
    expect(afterWrite?.pendingTool).toBeUndefined();

    // The operator-pinned connection still permits only one write, but the run
    // stays live so the model can finish or perform a read.
    const second = await broker(t, run, {
      op: 'tool',
      name: CREATE_ALIAS,
      args: { text: 'another' },
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: false, uncertain: false });
    expect(toolCalls).toEqual(['create_note']);
    expect(methods(calls).filter((method) => method === 'tools/call')).toHaveLength(1);

    // A read tool remains available after the write limit is reached.
    const read = await broker(t, run, {
      op: 'tool',
      name: LOOKUP_ALIAS,
      args: { query: 'q1' },
    });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ ok: true, text: 'Created EXAMPLE-1' });
    const afterRead = await runRow(t, run);
    expect(afterRead).toMatchObject({ status: 'running', toolCalls: 2 });
    expect(afterRead?.pendingTool).toBeUndefined();
    expect(toolCalls.filter((name) => name === 'lookup')).toHaveLength(1);
  });

  test('brokers only approved model fields and filters tool names from the per-run grant', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [LOOKUP_ALIAS]);

    const { fetchMock, calls } = automationFetch({
      provider: () =>
        Response.json({
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }],
        }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await broker(t, run, {
      op: 'model',
      input: {
        messages: [{ role: 'user', content: 'Summarize the recording.' }],
        tools: [
          {
            type: 'function',
            function: {
              name: LOOKUP_ALIAS,
              description: 'Look up a note',
              parameters: { type: 'object' },
            },
          },
        ],
      },
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['choices']);
    expect(JSON.stringify(payload)).not.toContain(MODEL_KEY);
    expect(JSON.stringify(payload)).not.toContain(MCP_TOKEN);

    const providerCalls = calls.filter(({ url }) => url === OPENAI_URL);
    expect(providerCalls).toHaveLength(1);
    expect(header(providerCalls[0], 'Authorization')).toBe(`Bearer ${MODEL_KEY}`);
    expect(header(providerCalls[0], 'OpenAI-Organization')).toBe('openai-org-must-not-cross');
    const upstream = JSON.parse(String(providerCalls[0]!.init?.body)) as {
      model: string;
      store: boolean;
      parallel_tool_calls: boolean;
      tools: Array<{ function: { name: string } }>;
    };
    expect(upstream.model).toBe('gpt-test');
    expect(upstream.store).toBe(false);
    expect(upstream.parallel_tool_calls).toBe(false);
    expect(upstream.tools.map((tool) => tool.function.name)).toEqual([LOOKUP_ALIAS]);
    expect(JSON.stringify(upstream)).not.toContain(MODEL_KEY);
    expect(JSON.stringify(upstream)).not.toContain(MCP_TOKEN);

    const disallowed = await broker(t, run, {
      op: 'model',
      input: {
        messages: [
          {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'call_1',
                type: 'function',
                function: { name: CREATE_ALIAS, arguments: '{}' },
              },
            ],
          },
        ],
      },
    });
    expect(disallowed.status).toBe(400);
    expect(calls.filter(({ url }) => url === OPENAI_URL)).toHaveLength(1);
  });
});

describe('broker custom MCP scope', () => {
  const createAlias = toolAlias(0, 'create_note');
  const lookupAlias = toolAlias(0, 'lookup');

  test('read-only exposes and grants only tools marked read-only', async () => {
    const t = newTest();
    const fixture = await setupCustomAutomation(t, {
      permission: 'read',
      maxWrites: '1',
      slug: 'custom-read',
    });
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [createAlias, lookupAlias]);

    const toolCalls: string[] = [];
    const { fetchMock, calls } = automationFetch({
      onToolCall: (name) => toolCalls.push(name),
    });
    vi.stubGlobal('fetch', fetchMock);

    const write = await broker(t, run, { op: 'tool', name: createAlias, args: { text: 'x' } });
    expect(write.status).toBe(200);
    expect(await write.json()).toEqual({ ok: false, uncertain: false });
    expect(toolCalls).toEqual([]);

    const read = await broker(t, run, { op: 'tool', name: lookupAlias, args: {} });
    expect(await read.json()).toEqual({ ok: true, text: 'Created EXAMPLE-1' });
    expect(toolCalls).toEqual(['lookup']);
    expect(methods(calls).filter((method) => method === 'tools/call')).toHaveLength(1);
  });

  test('write allows multiple changes up to the connection limit', async () => {
    const t = newTest();
    const fixture = await setupCustomAutomation(t, {
      permission: 'write',
      maxWrites: '3',
      slug: 'custom-write',
    });
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [createAlias, lookupAlias]);

    const toolCalls: string[] = [];
    const { fetchMock, calls } = automationFetch({
      onToolCall: (name) => toolCalls.push(name),
    });
    vi.stubGlobal('fetch', fetchMock);

    for (let index = 0; index < 3; index += 1) {
      const write = await broker(t, run, {
        op: 'tool',
        name: createAlias,
        args: { text: `change-${index}` },
      });
      expect(write.status).toBe(200);
      expect(await write.json()).toEqual({ ok: true, text: 'Created EXAMPLE-1' });
    }
    const after = await runRow(t, run);
    expect(after).toMatchObject({ status: 'running', toolCalls: 3, automaticAttempted: false });
    expect(after?.writeCounts).toEqual([{ connectionId: expect.anything(), count: 3 }]);
    expect(after?.pendingTool).toBeUndefined();

    const fourth = await broker(t, run, { op: 'tool', name: createAlias, args: { text: 'four' } });
    expect(await fourth.json()).toEqual({ ok: false, uncertain: false });
    expect(toolCalls).toEqual(['create_note', 'create_note', 'create_note']);

    const read = await broker(t, run, { op: 'tool', name: lookupAlias, args: {} });
    expect(await read.json()).toEqual({ ok: true, text: 'Created EXAMPLE-1' });
    expect(methods(calls).filter((method) => method === 'tools/call')).toHaveLength(4);
  });

  test('admin allows a destructive tool within the change limit', async () => {
    const t = newTest();
    const fixture = await setupCustomAutomation(t, {
      permission: 'admin',
      maxWrites: '1',
      slug: 'custom-admin',
    });
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    const destroyAlias = toolAlias(0, 'not_reviewed');
    await grant(t, run, [destroyAlias], { [destroyAlias]: 'destructive' });

    const toolCalls: string[] = [];
    const { fetchMock } = automationFetch({ onToolCall: (name) => toolCalls.push(name) });
    vi.stubGlobal('fetch', fetchMock);

    const destroy = await broker(t, run, { op: 'tool', name: destroyAlias, args: {} });
    expect(destroy.status).toBe(200);
    expect(await destroy.json()).toEqual({ ok: true, text: 'Created EXAMPLE-1' });
    expect(toolCalls).toEqual(['not_reviewed']);
    const after = await runRow(t, run);
    expect(after?.writeCounts).toEqual([{ connectionId: expect.anything(), count: 1 }]);

    const second = await broker(t, run, { op: 'tool', name: destroyAlias, args: {} });
    expect(await second.json()).toEqual({ ok: false, uncertain: false });
    expect(toolCalls).toEqual(['not_reviewed']);
  });
});

describe('OAuth client credentials MCP', () => {
  const createAlias = toolAlias(0, 'create_note');

  test('mints an access token for run discovery without sending it to the executor', async () => {
    const t = newTest();
    const fixture = await setupOAuthAutomation(t, {
      permission: 'admin',
      maxWrites: '3',
      slug: 'oauth-action',
    });
    const capture = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
      disclosure: 2,
    });
    await recordProcessed(t, fixture.seed.orgId, capture);
    const [run] = await runsFor(t, fixture.workspaceId);
    if (run === undefined) throw new Error('Expected a queued run');

    const { fetchMock, calls } = automationFetch();
    vi.stubGlobal('fetch', fetchMock);

    await t.action(internal.sessionAutomationAction.run, { runId: run._id });

    const tokenCall = calls.find(({ url }) => url === OAUTH_TOKEN_URL);
    expect(tokenCall).toBeDefined();
    expect(header(tokenCall, 'Authorization')).toMatch(/^Basic /);
    const initialize = calls.find(
      ({ url, init }) =>
        url === MCP_URL &&
        typeof init?.body === 'string' &&
        (JSON.parse(init.body) as { method?: string }).method === 'initialize',
    );
    expect(header(initialize, 'Authorization')).toBe(`Bearer ${OAUTH_ACCESS_TOKEN}`);

    const executorCall = calls.find(({ url }) => url === EXECUTOR_URL);
    const executorBody = String(executorCall?.init?.body);
    expect(executorBody).not.toContain(OAUTH_ACCESS_TOKEN);
    expect(executorBody).not.toContain(OAUTH_CLIENT_SECRET);
  });

  test('swaps the per-run permit for a stored OAuth access token at the broker', async () => {
    const t = newTest();
    const fixture = await setupOAuthAutomation(t, {
      permission: 'admin',
      maxWrites: '3',
      slug: 'oauth-swap',
    });
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [createAlias]);
    const key = await loadIntegrationSecretKey();
    if (key === null) throw new Error('Expected integration key');
    const encrypted = await encryptIntegrationSecret(
      key,
      'stored-oauth-token',
      integrationSecretAad(MCP_OAUTH_PROVIDER_ID, fixture.seed.orgId),
    );
    await t.mutation(internal.sessionAutomation.storeOAuthToken, {
      runId: run.runId,
      permitHash: run.permitHash,
      token: {
        connectionId: fixture.toolId,
        keyVersion: encrypted.keyVersion,
        iv: encrypted.iv,
        ciphertext: encrypted.ciphertext,
        expiresAt: Date.now() + 60_000,
      },
    });

    const { fetchMock, calls } = automationFetch();
    vi.stubGlobal('fetch', fetchMock);

    const response = await broker(t, run, {
      op: 'tool',
      name: createAlias,
      args: { text: 'swap' },
    });
    expect(await response.json()).toEqual({ ok: true, text: 'Created EXAMPLE-1' });
    expect(calls.some(({ url }) => url === OAUTH_TOKEN_URL)).toBe(false);
    const initialize = calls.find(
      ({ url, init }) =>
        url === MCP_URL &&
        typeof init?.body === 'string' &&
        (JSON.parse(init.body) as { method?: string }).method === 'initialize',
    );
    expect(header(initialize, 'Authorization')).toBe('Bearer stored-oauth-token');
  });

  test('refreshes an expired OAuth token before the tool call', async () => {
    const t = newTest();
    const fixture = await setupOAuthAutomation(t, {
      permission: 'admin',
      maxWrites: '3',
      slug: 'oauth-refresh',
    });
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [createAlias]);
    const key = await loadIntegrationSecretKey();
    if (key === null) throw new Error('Expected integration key');
    const encrypted = await encryptIntegrationSecret(
      key,
      'expired-oauth-token',
      integrationSecretAad(MCP_OAUTH_PROVIDER_ID, fixture.seed.orgId),
    );
    await t.mutation(internal.sessionAutomation.storeOAuthToken, {
      runId: run.runId,
      permitHash: run.permitHash,
      token: {
        connectionId: fixture.toolId,
        keyVersion: encrypted.keyVersion,
        iv: encrypted.iv,
        ciphertext: encrypted.ciphertext,
        expiresAt: Date.now() - 1,
      },
    });

    const { fetchMock, calls } = automationFetch();
    vi.stubGlobal('fetch', fetchMock);

    const response = await broker(t, run, {
      op: 'tool',
      name: createAlias,
      args: { text: 'refresh' },
    });
    expect(await response.json()).toEqual({ ok: true, text: 'Created EXAMPLE-1' });
    expect(calls.filter(({ url }) => url === OAUTH_TOKEN_URL)).toHaveLength(1);
    const initialize = calls.find(
      ({ url, init }) =>
        url === MCP_URL &&
        typeof init?.body === 'string' &&
        (JSON.parse(init.body) as { method?: string }).method === 'initialize',
    );
    expect(header(initialize, 'Authorization')).toBe(`Bearer ${OAUTH_ACCESS_TOKEN}`);
    const after = await runRow(t, run);
    expect(after?.oauthTokens?.[0]?.ciphertext).not.toBe(encrypted.ciphertext);
    expect(after?.oauthTokens?.[0]?.expiresAt).toBeGreaterThan(Date.now());
  });
});

describe('broker revocation', () => {
  test('stopping new dispatch on pause also revokes a running broker permit', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const queued = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
      disclosure: 2,
    });
    await recordProcessed(t, fixture.seed.orgId, queued);
    const [queuedRun] = await runsFor(t, fixture.workspaceId);
    if (queuedRun === undefined) throw new Error('Expected a queued run');

    const running = await startRun(t, fixture, queued);
    await grant(t, running, [LOOKUP_ALIAS]);

    await fixture.caller.mutation(api.sessionAutomation.pause, {
      expectedOrgId: fixture.seed.orgId,
      expectedActiveRevision: 1,
    });

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('A paused automation must not dispatch');
    });
    vi.stubGlobal('fetch', fetchMock);

    const live = await broker(t, running, { op: 'live' });
    expect(await live.json()).toEqual({ ok: false });
    const tool = await broker(t, running, { op: 'tool', name: LOOKUP_ALIAS, args: {} });
    expect(tool.status).toBe(200);
    expect(await tool.json()).toEqual({ ok: false, uncertain: false });

    await t.action(internal.sessionAutomationAction.run, { runId: queuedRun._id });

    expect(fetchMock).not.toHaveBeenCalled();
    const stopped = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', queuedRun._id));
    expect(stopped?.status).toBe('stopped');
    expect(stopped?.permitHash).toBeUndefined();
  });

  test('fails closed when the Better Auth organization no longer exists', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [LOOKUP_ALIAS]);

    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: {
          model: 'organization',
          where: [{ field: '_id', value: fixture.seed.orgId }],
        },
      });
    });

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('A removed tenant must not dispatch');
    });
    vi.stubGlobal('fetch', fetchMock);

    const live = await broker(t, run, { op: 'live' });
    expect(await live.json()).toEqual({ ok: false });
    const model = await broker(t, run, { op: 'model', input: {} });
    expect(model.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('fails closed after the selected connection is disabled or edited', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t);
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [LOOKUP_ALIAS]);

    await t.run(async (ctx) => {
      await ctx.db.patch('integrations', fixture.toolId, {
        state: 'disabled',
        updatedAt: Date.now() + 10_000,
      });
    });

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error('A revoked connection must not dispatch');
    });
    vi.stubGlobal('fetch', fetchMock);

    const live = await broker(t, run, { op: 'live' });
    expect(await live.json()).toEqual({ ok: false });
    const tool = await broker(t, run, { op: 'tool', name: LOOKUP_ALIAS, args: {} });
    expect(tool.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

async function rejectedCode(operation: Promise<unknown>): Promise<string | undefined> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof ConvexError) {
      return (error.data as { code?: string }).code;
    }
  }
  return undefined;
}

describe('reviewed issue automation', () => {
  test('saves, previews, and enables only the exact approved catalog plan', async () => {
    const t = newTest();
    const seed = await seedTenant(t, { slug: 'reviewed-save' });
    stubAutomationEnv(seed.orgId);
    vi.stubEnv(MCP_SERVERS_ENV, JSON.stringify(ISSUE_ALLOWLIST));
    const workspaceId = await seedWorkspace(t, seed.orgId);
    const toolId = await seedConnection(t, {
      workspaceId,
      orgId: seed.orgId,
      providerId: ISSUE_PROVIDER,
      config: {},
      secret: { token: MCP_TOKEN },
    });
    const caller = identityFor(t, seed);
    await caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: seed.orgId,
      revision: 0,
      prompt: '',
      toolIds: [],
      connectionIds: [toolId],
      reviewedIssue: true,
    });

    const overview = await caller.query(api.sessionAutomation.overview, {
      expectedOrgId: seed.orgId,
    });
    expect(overview?.draft).toMatchObject({
      revision: 1,
      prompt: '',
      modelId: null,
      toolIds: [toolId],
      reviewedIssue: true,
    });
    expect(overview?.reviewedIssuePreview).toMatchObject({
      connectionId: toolId,
      destination: ISSUE_DESTINATION,
      toolName: ISSUE_TOOL,
      version: REVIEWED_ISSUE_ACTION_VERSION,
      connectionName: ISSUE_PROVIDER,
    });
    const token = overview!.reviewedIssuePreview!.approvalToken;
    expect(token).toMatch(/^r1\./);

    // Missing approval never publishes the write.
    expect(
      await rejectedCode(
        caller.mutation(api.sessionAutomation.enable, {
          expectedOrgId: seed.orgId,
          revision: 1,
          expectedActiveRevision: null,
        }),
      ),
    ).toBe('workflow_conflict');

    // A changed connection pin invalidates the old exact approval.
    await t.run(async (ctx) => {
      await ctx.db.patch('integrations', toolId, { updatedAt: Date.now() + 10_000 });
    });
    expect(
      await rejectedCode(
        caller.mutation(api.sessionAutomation.enable, {
          expectedOrgId: seed.orgId,
          revision: 1,
          expectedActiveRevision: null,
          approvalToken: token,
        }),
      ),
    ).toBe('workflow_conflict');

    const refreshed = await caller.query(api.sessionAutomation.overview, {
      expectedOrgId: seed.orgId,
    });
    const freshToken = refreshed!.reviewedIssuePreview!.approvalToken;
    expect(freshToken).not.toBe(token);
    await caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: seed.orgId,
      revision: 1,
      expectedActiveRevision: null,
      approvalToken: freshToken,
    });

    const activation = await t.run(async (ctx) =>
      ctx.db
        .query('sessionAutomationActivations')
        .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
        .unique(),
    );
    expect(activation).toMatchObject({
      workspaceId,
      revision: 1,
      prompt: '',
      reviewedIssue: true,
      reviewedIssuePlan: {
        destination: ISSUE_DESTINATION,
        toolName: ISSUE_TOOL,
        version: REVIEWED_ISSUE_ACTION_VERSION,
      },
    });
    expect(activation?.model).toBeUndefined();
    expect(activation?.tools).toHaveLength(1);
  });

  test('rejects a reviewed draft without exactly one approved catalog connection', async () => {
    const t = newTest();
    const seed = await seedTenant(t, { slug: 'reviewed-invalid' });
    stubAutomationEnv(seed.orgId);
    vi.stubEnv(MCP_SERVERS_ENV, JSON.stringify(ISSUE_ALLOWLIST));
    const workspaceId = await seedWorkspace(t, seed.orgId);
    const toolId = await seedConnection(t, {
      workspaceId,
      orgId: seed.orgId,
      providerId: ISSUE_PROVIDER,
      config: {},
      secret: { token: MCP_TOKEN },
    });
    const customId = await seedConnection(t, {
      workspaceId,
      orgId: seed.orgId,
      providerId: MCP_CUSTOM_PROVIDER_ID,
      config: { url: MCP_URL, permission: 'write', maxWrites: '1' },
      secret: { token: MCP_TOKEN },
    });
    const caller = identityFor(t, seed);

    expect(
      await rejectedCode(
        caller.mutation(api.sessionAutomation.save, {
          expectedOrgId: seed.orgId,
          revision: 0,
          prompt: '',
          toolIds: [],
          connectionIds: [toolId, toolId],
          reviewedIssue: true,
        }),
      ),
    ).toBe('invalid_workflow');
    expect(
      await rejectedCode(
        caller.mutation(api.sessionAutomation.save, {
          expectedOrgId: seed.orgId,
          revision: 0,
          prompt: '',
          toolIds: [],
          connectionIds: [customId],
          reviewedIssue: true,
        }),
      ),
    ).toBe('workflow_connections_required');
    expect(
      await rejectedCode(
        caller.mutation(api.sessionAutomation.save, {
          expectedOrgId: seed.orgId,
          revision: 0,
          prompt: 'model mode',
          modelId: await seedConnection(t, {
            workspaceId,
            orgId: seed.orgId,
            providerId: 'openai',
            config: { defaultModel: 'gpt-test' },
            secret: { apiKey: MODEL_KEY },
          }),
          toolIds: [],
          connectionIds: [toolId],
          reviewedIssue: true,
        }),
      ),
    ).toBe('invalid_workflow');
  });

  test('enqueues reviewed runs only after the version 3 disclosure', async () => {
    const t = newTest();
    const fixture = await setupReviewedAutomation(t);
    const activation = await t.run(async (ctx) =>
      ctx.db.get('sessionAutomationActivations', fixture.activationId),
    );
    const afterActivation = activation!.enabledAt + 1_000;

    const writeCapture = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: afterActivation,
      disclosure: 3,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, writeCapture)).toBe(true);

    const modelOnly = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: afterActivation,
      disclosure: 2,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, modelOnly)).toBe(true);

    const before = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: afterActivation - 2_000,
      disclosure: 3,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, before)).toBe(true);

    const runs = await runsFor(t, fixture.workspaceId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ captureId: writeCapture.id, status: 'queued' });
  });

  test('keeps model automation working for the version 3 marker', async () => {
    const t = newTest();
    const fixture = await setupAutomation(t, 'model-v3');
    const activation = await t.run(async (ctx) =>
      ctx.db.get('sessionAutomationActivations', fixture.activationId),
    );
    const capture = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 1_000,
      disclosure: 3,
    });
    expect(await recordProcessed(t, fixture.seed.orgId, capture)).toBe(true);
    const runs = await runsFor(t, fixture.workspaceId);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('queued');
  });

  test('dispatches the reviewed action without a model and signs the exact plan', async () => {
    const t = newTest();
    const fixture = await setupReviewedAutomation(t);
    const activation = await t.run(async (ctx) =>
      ctx.db.get('sessionAutomationActivations', fixture.activationId),
    );
    const capture = await seedQueuedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: activation!.enabledAt + 1_000,
      disclosure: 3,
    });
    await recordProcessed(t, fixture.seed.orgId, capture);
    const [queued] = await runsFor(t, fixture.workspaceId);
    if (queued === undefined) throw new Error('Expected a queued reviewed run');

    const { fetchMock, calls } = automationFetch({
      mcpUrl: ISSUE_URL,
      mcpTools: ISSUE_TOOLS,
      executor: () => Response.json({ status: 'completed', toolCalls: 1 }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await t.action(internal.sessionAutomationAction.run, { runId: queued._id });

    const actionUrl = automationActionsUrl(EXECUTOR_URL);
    const actionCalls = calls.filter(({ url }) => url === actionUrl);
    expect(actionCalls).toHaveLength(1);
    const body = JSON.parse(String(actionCalls[0]!.init?.body)) as {
      runId: string;
      permit: string;
      actionId: string;
      actionVersion: number;
      destination: string;
      input: string;
      grant: {
        version: number;
        digest: string;
        signature: string;
        tools: Array<Record<string, unknown>>;
      };
    };
    const recording = `${RECORDING_CAPTION}\nThe setting is still wrong after a reload.`;
    const plan = reviewedIssueArgs(ISSUE_DESTINATION, recording);
    expect(plan).not.toBeNull();
    expect(body).toMatchObject({
      runId: queued._id,
      actionId: REVIEWED_ISSUE_ACTION.id,
      actionVersion: REVIEWED_ISSUE_ACTION.version,
      destination: ISSUE_DESTINATION,
      input: plan!.body,
    });
    expect(body.grant.version).toBe(REVIEWED_ISSUE_GRANT_VERSION);
    expect(body.grant.tools).toEqual([
      {
        name: REVIEWED_ISSUE_TOOL_NAME,
        alias: ISSUE_ALIAS,
        description: 'Create the reviewed issue.',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
        readOnly: false,
      },
    ]);
    const signed = await signReviewedIssueGrant(EXECUTOR_KEY, {
      runId: queued._id,
      permit: body.permit,
      input: body.input,
      destination: body.destination,
      grant: {
        version: REVIEWED_ISSUE_GRANT_VERSION,
        tools: [{ name: REVIEWED_ISSUE_TOOL_NAME, alias: ISSUE_ALIAS, readOnly: false }],
      },
    });
    expect(body.grant.digest).toBe(signed.digest);
    expect(body.grant.signature).toBe(signed.signature);
    expect(calls.some(({ url }) => url === OPENAI_URL)).toBe(false);
    expect(methods(calls, ISSUE_URL)).not.toContain('tools/call');
    const finished = await t.run(async (ctx) => ctx.db.get('sessionAutomationRuns', queued._id));
    expect(finished?.status).toBe('completed');
    expect(finished?.allowedTools).toBeUndefined();
  });

  test('broker atomically enforces one write, exact keys, and the pinned destination', async () => {
    const t = newTest();
    const fixture = await setupReviewedAutomation(t, 'reviewed-broker');
    const capture = await seedProcessedCapture(t, {
      orgId: fixture.seed.orgId,
      createdAt: Date.now() + 1_000,
      disclosure: 3,
    });
    const run = await startRun(t, fixture, capture);
    await grant(t, run, [ISSUE_ALIAS], { [ISSUE_ALIAS]: 'write' });

    const toolCalls: Array<{ name: string; args?: Record<string, unknown> }> = [];
    const { fetchMock, calls } = automationFetch({
      mcpUrl: ISSUE_URL,
      mcpTools: ISSUE_TOOLS,
      toolText: 'Created acme/issues#42',
      onToolCall: (name, args) => toolCalls.push({ name, args }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const wrongDestination = await broker(t, run, {
      op: 'tool',
      name: ISSUE_ALIAS,
      args: { destination: 'acme/other', title: 'Title', body: 'Body' },
    });
    expect(await wrongDestination.json()).toEqual({ ok: false, uncertain: false });

    const extraKey = await broker(t, run, {
      op: 'tool',
      name: ISSUE_ALIAS,
      args: { destination: ISSUE_DESTINATION, title: 'Title', body: 'Body', extra: 'x' },
    });
    expect(await extraKey.json()).toEqual({ ok: false, uncertain: false });

    const model = await broker(t, run, { op: 'model', input: {} });
    expect(model.status).toBe(403);
    expect(await model.json()).toEqual({ error: 'not_available' });
    expect(toolCalls).toHaveLength(0);

    const plan = reviewedIssueArgs(ISSUE_DESTINATION, RECORDING_CAPTION)!;
    const created = await broker(t, run, {
      op: 'tool',
      name: ISSUE_ALIAS,
      args: plan,
    });
    expect(created.status).toBe(200);
    expect(await created.json()).toEqual({ ok: true, text: 'Created acme/issues#42' });
    expect(toolCalls).toEqual([{ name: ISSUE_TOOL, args: plan }]);
    expect(methods(calls, ISSUE_URL).filter((method) => method === 'tools/call')).toHaveLength(1);

    const after = await runRow(t, run);
    expect(after).toMatchObject({ status: 'running', toolCalls: 1 });
    expect(after?.writeCounts).toEqual([{ connectionId: fixture.toolId, count: 1 }]);
    expect(after?.pendingTool).toBeUndefined();

    const second = await broker(t, run, {
      op: 'tool',
      name: ISSUE_ALIAS,
      args: plan,
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: false, uncertain: false });
    expect(toolCalls).toHaveLength(1);
    expect(methods(calls, ISSUE_URL).filter((method) => method === 'tools/call')).toHaveLength(1);
  });

  test('rejects a stale approval after the draft revision changes', async () => {
    const t = newTest();
    const seed = await seedTenant(t, { slug: 'reviewed-revision' });
    stubAutomationEnv(seed.orgId);
    vi.stubEnv(MCP_SERVERS_ENV, JSON.stringify(ISSUE_ALLOWLIST));
    const workspaceId = await seedWorkspace(t, seed.orgId);
    const toolId = await seedConnection(t, {
      workspaceId,
      orgId: seed.orgId,
      providerId: ISSUE_PROVIDER,
      config: {},
      secret: { token: MCP_TOKEN },
    });
    const caller = identityFor(t, seed);
    await caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: seed.orgId,
      revision: 0,
      prompt: '',
      toolIds: [],
      connectionIds: [toolId],
      reviewedIssue: true,
    });
    const first = await caller.query(api.sessionAutomation.overview, {
      expectedOrgId: seed.orgId,
    });
    const staleToken = first!.reviewedIssuePreview!.approvalToken;

    await caller.mutation(api.sessionAutomation.save, {
      expectedOrgId: seed.orgId,
      revision: 1,
      prompt: '',
      toolIds: [],
      connectionIds: [toolId],
      reviewedIssue: true,
    });
    expect(
      await rejectedCode(
        caller.mutation(api.sessionAutomation.enable, {
          expectedOrgId: seed.orgId,
          revision: 2,
          expectedActiveRevision: null,
          approvalToken: staleToken,
        }),
      ),
    ).toBe('workflow_conflict');

    const second = await caller.query(api.sessionAutomation.overview, {
      expectedOrgId: seed.orgId,
    });
    await caller.mutation(api.sessionAutomation.enable, {
      expectedOrgId: seed.orgId,
      revision: 2,
      expectedActiveRevision: null,
      approvalToken: second!.reviewedIssuePreview!.approvalToken,
    });
    expect(
      await t.run(async (ctx) =>
        ctx.db
          .query('sessionAutomationActivations')
          .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
          .unique(),
      ),
    ).toMatchObject({ revision: 2, reviewedIssue: true });
  });
});
