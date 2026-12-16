import { convexTest } from 'convex-test';
import type { UserIdentity } from 'convex/server';
import { afterEach, describe, expect, test, vi } from 'vitest';

import processorClaimJson from '../../../fixtures/contracts/v1/processor-claim.json?raw';
import processorOutcomeJson from '../../../fixtures/contracts/v1/processor-outcome.json?raw';
import processorRecoveryJson from '../../../fixtures/contracts/v1/processor-recovery.json?raw';
import rawUploadJson from '../../../fixtures/contracts/v1/raw-upload.json?raw';
import { api, components, internal } from './_generated/api';
import type { Doc } from './_generated/dataModel';
import schema from './schema';
import betterAuthSchema from './betterAuth/schema';
import { createCaptureCapability } from './captures/captureCapability';
import {
  CAPTURE_MAX_TRANSIENT_RETRIES,
  CAPTURE_MAX_UPLOAD_BYTES,
  CAPTURE_QUEUE_LIMIT,
  captureRetryDelayMs,
  parseCaptureCapability,
} from './captures/capturePolicy';
import {
  encodeBase64Url,
  encodeSessionMetadataHeader,
  SESSION_METADATA_LIMITS,
} from './captures/sessionMetadata';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);

const ISSUER = 'https://convex.test';
const ORIGIN = 'https://embed.example.test';
const SIGNING_SECRET = 'capture_signing_secret_0123456789abcdefghijklmnopqrstuvwxyz';
const PROCESSOR_TOKEN = 'processor_token_0123456789abcdefghijklmnopqrstuv';

function newTest() {
  const t = convexTest(schema, modules);
  t.registerComponent('betterAuth', betterAuthSchema, authModules);
  return t;
}

type Test = ReturnType<typeof newTest>;

type SeededTenant = {
  userId: string;
  orgId: string;
  memberId: string;
  sessionId: string;
};

type TestSite = {
  embedId: Doc<'embeds'>['_id'];
  publicKey: string;
  origin: string;
  token: string;
};

function identity(claims: Record<string, unknown>): Partial<UserIdentity> {
  return {
    issuer: ISSUER,
    ...claims,
  } as Partial<UserIdentity>;
}

async function seedTenant(
  t: Test,
  options: {
    slug: string;
    role?: string;
    activeOrganization?: boolean;
  },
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
    const member = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'member',
        data: {
          organizationId: organization._id,
          userId: user._id,
          role: options.role ?? 'member',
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
          ...(options.activeOrganization === false
            ? {}
            : { activeOrganizationId: organization._id }),
        },
      },
    });

    return {
      userId: user._id,
      orgId: organization._id,
      memberId: member._id,
      sessionId: session._id,
    };
  });
}

function callerFor(t: Test, seed: SeededTenant) {
  return t.withIdentity(identity({ subject: seed.userId, sessionId: seed.sessionId }));
}

let siteCounter = 0;

/**
 * Register a site directly in the test database and mint the same capability
 * the admin list would show. This keeps upload tests focused on the HTTP and
 * tenant boundary; `embeds.list` token issuance is covered in backend.test.ts.
 */
async function setupSite(
  t: Test,
  seed: SeededTenant,
  options: { origin?: string; publicKey?: string } = {},
): Promise<TestSite> {
  const origin = options.origin ?? ORIGIN;
  siteCounter += 1;
  const publicKey = options.publicKey ?? `pk_test_site_${siteCounter.toString().padStart(20, '0')}`;
  const embedId = await t.run(async (ctx) => {
    const existing = await ctx.db
      .query('workspaces')
      .withIndex('by_org', (q) => q.eq('orgId', seed.orgId))
      .unique();
    const workspaceId =
      existing?._id ??
      (await ctx.db.insert('workspaces', {
        orgId: seed.orgId,
        createdAt: Date.now(),
        createdBy: 'test',
      }));
    return await ctx.db.insert('embeds', {
      workspaceId,
      name: 'Test site',
      origin,
      publicKey,
      metadata: {},
      createdAt: Date.now(),
      createdBy: 'test',
    });
  });

  const token = await createCaptureCapability(SIGNING_SECRET, {
    publicKey,
    origin,
    orgId: seed.orgId,
  });
  if (token === null) {
    throw new Error('Could not mint a test site capability');
  }
  return { embedId, publicKey, origin, token };
}

function stubSigningEnv(secret: string = SIGNING_SECRET): void {
  vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', secret);
}

function stubProcessorEnv(orgId: string, token: string = PROCESSOR_TOKEN): void {
  vi.stubEnv('HIGHLITE_CAPTURE_ORG_ID', orgId);
  vi.stubEnv('HIGHLITE_CAPTURE_PROCESSOR_TOKEN', token);
}

async function setupCapture(
  t: Test,
  options: { slug: string; role?: string; origin?: string; processorOrgId?: string },
): Promise<{ seed: SeededTenant; site: TestSite }> {
  const seed = await seedTenant(t, { slug: options.slug, role: options.role });
  const site = await setupSite(t, seed, { origin: options.origin });
  stubSigningEnv();
  stubProcessorEnv(options.processorOrgId ?? seed.orgId);
  return { seed, site };
}

function uuid(value: number): string {
  return `00000000-0000-4000-8000-${value.toString(16).padStart(12, '0')}`;
}

function zipBytes(size = 32): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size);
  bytes.set([0x50, 0x4b, 0x03, 0x04]);
  for (let index = 4; index < size; index++) {
    bytes[index] = index % 251;
  }
  return bytes;
}

type UploadOptions = {
  origin?: string | null;
  token?: string | null;
  uploadId?: string | null;
  body?: BodyInit | null;
  contentType?: string | null;
  contentLength?: string | null;
  contentEncoding?: string | null;
  metadataHeader?: string | null;
  workflowDisclosure?: string | null;
};

async function upload(t: Test, site: TestSite, options: UploadOptions = {}) {
  const headers: Record<string, string> = {};
  if (options.origin !== null) {
    headers.Origin = options.origin ?? site.origin;
  }
  if (options.token !== null) {
    headers.Authorization = `Bearer ${options.token ?? site.token}`;
  }
  if (options.uploadId !== null) {
    headers['X-Highlite-Upload-Id'] = options.uploadId ?? uuid(1);
  }
  if (options.contentType !== null) {
    headers['Content-Type'] = options.contentType ?? 'application/zip';
  }
  if (options.contentLength !== null && options.contentLength !== undefined) {
    headers['Content-Length'] = options.contentLength;
  }
  if (options.contentEncoding !== null && options.contentEncoding !== undefined) {
    headers['Content-Encoding'] = options.contentEncoding;
  }
  if (options.metadataHeader !== null && options.metadataHeader !== undefined) {
    headers['X-Highlite-Session-Metadata'] = options.metadataHeader;
  }
  if (options.workflowDisclosure !== null && options.workflowDisclosure !== undefined) {
    headers['X-Highlite-Workflow-Disclosure'] = options.workflowDisclosure;
  }

  const isStream = options.body instanceof ReadableStream;
  return await t.fetch('/api/capture-upload', {
    method: 'POST',
    headers,
    body: options.body === undefined ? zipBytes() : options.body,
    ...(isStream ? { duplex: 'half' } : {}),
  } as RequestInit);
}

async function source(
  t: Test,
  sessionId: string,
  options: { token?: string | null; origin?: string | null; ids?: string[] } = {},
) {
  const headers: Record<string, string> = {};
  if (options.origin) {
    headers.Origin = options.origin;
  }
  if (options.token !== null) {
    headers.Authorization = `Bearer ${options.token ?? PROCESSOR_TOKEN}`;
  }
  const ids = options.ids ?? [sessionId];
  const query = ids.map((id) => `id=${encodeURIComponent(id)}`).join('&');
  return await t.fetch(`/api/capture-upload/source?${query}`, {
    method: 'GET',
    headers,
  });
}

async function errorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    return (error as { data?: { code?: string } }).data?.code;
  }
  throw new Error('Expected the Convex function to reject');
}

async function storedFileCount(t: Test): Promise<number> {
  return (await storedFileIds(t)).length;
}

async function storedFileIds(t: Test): Promise<string[]> {
  return await t.run(async (ctx) => {
    const files = await ctx.db.system.query('_storage').collect();
    return files.map((file) => file._id).sort();
  });
}

async function captureRowCount(t: Test): Promise<number> {
  return await t.run(async (ctx) => (await ctx.db.query('captureUploads').collect()).length);
}

async function setExpired(t: Test, sessionId: string): Promise<void> {
  await t.run(async (ctx) => {
    const rows = await ctx.db.query('captureUploads').collect();
    const row = rows.find((candidate) => candidate.sessionId === sessionId);
    if (row === undefined) {
      throw new Error('missing capture upload row');
    }
    await ctx.db.patch('captureUploads', row._id, { expiresAt: Date.now() - 1_000 });
  });
}

async function seedQueuedRow(
  t: Test,
  options: {
    orgId: string;
    uploadId: string;
    sessionId: string;
    createdAt: number;
    expiresAt: number;
    sizeBytes?: number;
  },
): Promise<void> {
  await t.run(async (ctx) => {
    const sizeBytes = options.sizeBytes ?? 8;
    const storageId = await ctx.storage.store(
      new Blob([zipBytes(sizeBytes)], { type: 'application/zip' }),
    );
    await ctx.db.insert('captureUploads', {
      orgId: options.orgId,
      uploadId: options.uploadId,
      sessionId: options.sessionId,
      status: 'queued',
      sizeBytes,
      storageId,
      createdAt: options.createdAt,
      expiresAt: options.expiresAt,
    });
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('capture upload CORS preflight', () => {
  test('allows only a registered origin, method, and request headers', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'preflight', role: 'admin' });

    const response = await t.fetch('/api/capture-upload', {
      method: 'OPTIONS',
      headers: {
        Origin: site.origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers':
          'authorization, content-type, x-highlite-upload-id, x-highlite-session-metadata, x-highlite-workflow-disclosure',
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(site.origin);
    expect(response.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS');
    expect(response.headers.get('Access-Control-Allow-Headers')).toBe(
      'Authorization, Content-Type, X-Highlite-Upload-Id, X-Highlite-Session-Metadata, X-Highlite-Workflow-Disclosure',
    );
    expect(response.headers.get('Access-Control-Expose-Headers')).toBe(
      'X-Highlite-Upload-Id, Retry-After',
    );
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Vary')).toBe('Origin');
    expect(await response.text()).toBe('');

    const wrongOrigin = await t.fetch('/api/capture-upload', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://other.example.test',
        'Access-Control-Request-Method': 'POST',
      },
    });
    expect(wrongOrigin.status).toBe(403);
    expect(wrongOrigin.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(wrongOrigin.headers.get('Cache-Control')).toBe('no-store');

    const extraHeader = await t.fetch('/api/capture-upload', {
      method: 'OPTIONS',
      headers: {
        Origin: site.origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, x-secret',
      },
    });
    expect(extraHeader.status).toBe(403);
    expect(extraHeader.headers.get('Access-Control-Allow-Origin')).toBe(site.origin);

    const wrongMethod = await t.fetch('/api/capture-upload', {
      method: 'OPTIONS',
      headers: {
        Origin: site.origin,
        'Access-Control-Request-Method': 'GET',
      },
    });
    expect(wrongMethod.status).toBe(403);
  });

  test('matches a wildcard site and echoes only the concrete subdomain', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, {
      slug: 'preflight-wildcard',
      role: 'admin',
      origin: 'https://*.example.test',
    });
    const direct = await t.fetch('/api/capture-upload', {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.example.test', 'Access-Control-Request-Method': 'POST' },
    });
    expect(direct.status).toBe(204);
    expect(direct.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.test');

    for (const origin of ['https://example.test', 'https://a.b.example.test']) {
      const rejected = await t.fetch('/api/capture-upload', {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
      });
      expect(rejected.status).toBe(403);
      expect(rejected.headers.get('Access-Control-Allow-Origin')).toBeNull();
    }

    expect(
      (await upload(t, site, { origin: 'https://app.example.test', uploadId: uuid(90) })).status,
    ).toBe(201);
    expect(
      (await upload(t, site, { origin: 'https://example.test', uploadId: uuid(91) })).status,
    ).toBe(401);
    expect(
      (await upload(t, site, { origin: 'https://a.b.example.test', uploadId: uuid(92) })).status,
    ).toBe(401);
  });

  test('scopes loopback HTTP to a registered site and rejects plain HTTP elsewhere', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, {
      slug: 'preflight-loopback',
      role: 'admin',
      origin: 'http://localhost:5173',
    });

    const loopback = await t.fetch('/api/capture-upload', {
      method: 'OPTIONS',
      headers: { Origin: site.origin, 'Access-Control-Request-Method': 'POST' },
    });
    expect(loopback.status).toBe(204);
    expect(loopback.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');

    const insecure = await t.fetch('/api/capture-upload', {
      method: 'OPTIONS',
      headers: { Origin: 'http://example.com', 'Access-Control-Request-Method': 'POST' },
    });
    expect(insecure.status).toBe(403);
    expect(insecure.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });

  test('fails closed when the deployment has no signing key', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'preflight-unconfigured', role: 'admin' });
    vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', '');

    const response = await t.fetch('/api/capture-upload', {
      method: 'OPTIONS',
      headers: { Origin: site.origin, 'Access-Control-Request-Method': 'POST' },
    });
    expect(response.status).toBe(503);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
  });
});

describe('capture upload POST', () => {
  test('stores one raw ZIP and exposes only the queued DTO', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-owner', role: 'owner' });

    const body = zipBytes(128);
    const response = await upload(t, site, {
      uploadId: uuid(1).toUpperCase(),
      body,
    });

    expect(response.status).toBe(201);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(site.origin);
    expect(response.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    expect(response.headers.get('Access-Control-Expose-Headers')).toBe(
      'X-Highlite-Upload-Id, Retry-After',
    );
    expect(response.headers.get('X-Highlite-Upload-Id')).toBe(uuid(1));
    expect(response.headers.get('Cache-Control')).toBe('no-store');

    const payload = await response.json();
    expect(payload).toEqual({ sessionId: expect.any(String), status: 'queued' });
    expect(payload.sessionId).toMatch(/^cap_[A-Za-z0-9_-]+$/);
    expect(Object.keys(payload).sort()).toEqual(['sessionId', 'status']);

    const listed = await callerFor(t, seed).query(api.captureUploads.listQueued, {
      expectedOrgId: seed.orgId,
    });
    expect(listed).toEqual([
      {
        sessionId: payload.sessionId,
        createdAt: expect.any(Number),
        sizeBytes: body.byteLength,
        status: 'queued',
        metadata: {},
      },
    ]);
    expect(Object.keys(listed[0]!).sort()).toEqual(
      ['createdAt', 'metadata', 'sessionId', 'sizeBytes', 'status'].sort(),
    );
    expect(JSON.stringify(listed)).not.toMatch(/storage|convex\.cloud|https?:\/\//);

    const downloaded = await source(t, payload.sessionId);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get('Content-Type')).toBe('application/zip');
    expect(downloaded.headers.get('Cache-Control')).toBe('no-store');
    expect(downloaded.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(body);
  });

  test('persists bounded UTF-8 host labels and keeps the first retry metadata', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-labels', role: 'member' });
    const labels = { env: 'production', user: 'Zoë ✅' };
    const header = encodeSessionMetadataHeader(labels)!;

    const first = await upload(t, site, {
      uploadId: uuid(700),
      body: zipBytes(32),
      metadataHeader: header,
    });
    expect(first.status).toBe(201);
    const firstPayload = await first.json();

    const listed = await callerFor(t, seed).query(api.captureUploads.listQueued, {
      expectedOrgId: seed.orgId,
    });
    expect(listed).toEqual([
      {
        sessionId: firstPayload.sessionId,
        createdAt: expect.any(Number),
        sizeBytes: 32,
        status: 'queued',
        metadata: labels,
      },
    ]);

    // A retry may carry different mutable host values, but the first committed
    // metadata is immutable for that upload id.
    const retryHeader = encodeSessionMetadataHeader({ env: 'staging', user: 'someone-else' })!;
    const retry = await upload(t, site, {
      uploadId: uuid(700),
      body: zipBytes(48),
      metadataHeader: retryHeader,
    });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(firstPayload);

    const afterRetry = await callerFor(t, seed).query(api.captureUploads.listQueued, {
      expectedOrgId: seed.orgId,
    });
    expect(afterRetry[0]!.metadata).toEqual(labels);
  });

  test('accepts old clients without the header and rejects malformed headers', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-labels-legacy', role: 'member' });

    const legacy = await upload(t, site, { uploadId: uuid(710), body: zipBytes(16) });
    expect(legacy.status).toBe(201);
    const legacyPayload = await legacy.json();
    const listed = await callerFor(t, seed).query(api.captureUploads.listQueued, {
      expectedOrgId: seed.orgId,
    });
    expect(listed[0]!.metadata).toEqual({});

    for (const metadataHeader of [
      '',
      'not+base64url',
      'A'.repeat(SESSION_METADATA_LIMITS.maxHeaderLength + 1),
      encodeBase64Url(new TextEncoder().encode('{"__proto__":"x"}')),
    ]) {
      const response = await upload(t, site, {
        uploadId: uuid(711),
        body: zipBytes(16),
        metadataHeader,
      });
      expect(response.status).toBe(400);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(site.origin);
      expect(await response.json()).toEqual({ error: 'Upload rejected.' });
    }

    expect(await storedFileCount(t)).toBe(1);
    expect(
      await callerFor(t, seed).query(api.captureUploads.listQueued, {
        expectedOrgId: seed.orgId,
      }),
    ).toHaveLength(1);
    expect(legacyPayload.sessionId).toMatch(/^cap_/);
  });

  test('records only understood workflow disclosure versions and never upgrades a retry', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'capture-disclosure', role: 'member' });

    const legacy = await upload(t, site, {
      uploadId: uuid(730),
      body: zipBytes(16),
      workflowDisclosure: '1',
    });
    expect(legacy.status).toBe(201);
    const legacyPayload = await legacy.json();

    // A manual retry of the same upload cannot upgrade the stored marker.
    const upgraded = await upload(t, site, {
      uploadId: uuid(730),
      body: zipBytes(16),
      workflowDisclosure: '2',
    });
    expect(upgraded.status).toBe(200);
    expect(await upgraded.json()).toEqual(legacyPayload);

    const current = await upload(t, site, {
      uploadId: uuid(731),
      body: zipBytes(16),
      workflowDisclosure: '4',
    });
    expect(current.status).toBe(201);
    const currentPayload = await current.json();

    const downgraded = await upload(t, site, {
      uploadId: uuid(731),
      body: zipBytes(16),
      workflowDisclosure: '1',
    });
    expect(downgraded.status).toBe(200);
    expect(await downgraded.json()).toEqual(currentPayload);

    const unmarked = await upload(t, site, { uploadId: uuid(732), body: zipBytes(16) });
    expect(unmarked.status).toBe(201);
    const unmarkedPayload = await unmarked.json();

    const lateMarker = await upload(t, site, {
      uploadId: uuid(732),
      body: zipBytes(16),
      workflowDisclosure: '2',
    });
    expect(lateMarker.status).toBe(200);
    expect(await lateMarker.json()).toEqual(unmarkedPayload);

    const modelMarker = await upload(t, site, {
      uploadId: uuid(734),
      body: zipBytes(16),
      workflowDisclosure: '2',
    });
    expect(modelMarker.status).toBe(201);
    const modelPayload = await modelMarker.json();

    // A newer marker version is a consent record this deployment does not
    // understand, so it is stored as absent rather than rejecting the upload.
    const unknown = await upload(t, site, {
      uploadId: uuid(733),
      body: zipBytes(16),
      workflowDisclosure: '5',
    });
    expect(unknown.status).toBe(201);
    const unknownPayload = await unknown.json();

    const rows = await t.run(async (ctx) => await ctx.db.query('captureUploads').collect());
    const bySession = new Map(rows.map((row) => [row.sessionId, row]));
    expect(bySession.get(legacyPayload.sessionId)?.workflowDisclosure).toBe(1);
    expect(bySession.get(currentPayload.sessionId)?.workflowDisclosure).toBe(4);
    expect(bySession.get(modelPayload.sessionId)?.workflowDisclosure).toBe(2);
    expect(bySession.get(unmarkedPayload.sessionId)?.workflowDisclosure).toBeUndefined();
    expect(bySession.get(unknownPayload.sessionId)?.workflowDisclosure).toBeUndefined();
  });

  test('is idempotent across retries and concurrent duplicate requests', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'capture-retry', role: 'member' });

    const first = await upload(t, site, { uploadId: uuid(2), body: zipBytes(64) });
    expect(first.status).toBe(201);
    const firstPayload = await first.json();

    const retry = await upload(t, site, { uploadId: uuid(2), body: zipBytes(96) });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(firstPayload);
    expect(await storedFileCount(t)).toBe(1);

    const [left, right] = await Promise.all([
      upload(t, site, { uploadId: uuid(3), body: zipBytes(32) }),
      upload(t, site, { uploadId: uuid(3), body: zipBytes(32) }),
    ]);
    const responses = [left, right];
    const statuses = [left.status, right.status].sort((a, b) => a - b);
    expect([
      [200, 201],
      [201, 409],
    ]).toContainEqual(statuses);
    const created = responses.find((response) => response.status === 201);
    expect(created).toBeDefined();
    const createdPayload = await created!.json();
    const other = responses.find((response) => response !== created)!;
    if (other.status === 409) {
      expect(other.headers.get('Retry-After')).toBe('1');
      const retried = await upload(t, site, { uploadId: uuid(3), body: zipBytes(32) });
      expect(retried.status).toBe(200);
      expect(await retried.json()).toEqual(createdPayload);
    } else {
      expect(other.status).toBe(200);
      expect(await other.json()).toEqual(createdPayload);
    }
    expect(await storedFileCount(t)).toBe(2);
  });

  test('rejects missing, malformed, foreign, and cross-origin credentials', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-reject', role: 'admin' });
    const otherSeed = await seedTenant(t, { slug: 'capture-reject-other', role: 'admin' });
    const otherSite = await setupSite(t, otherSeed, { origin: 'https://other.example.test' });

    expect((await upload(t, site, { token: null })).status).toBe(401);
    expect((await upload(t, site, { token: 'wrong-token' })).status).toBe(401);
    expect((await upload(t, site, { token: PROCESSOR_TOKEN })).status).toBe(401);
    expect((await upload(t, site, { token: 'A'.repeat(64) })).status).toBe(401);
    // The bare publishable key is not an upload credential.
    expect((await upload(t, site, { token: site.publicKey })).status).toBe(401);
    expect((await upload(t, site, { origin: null })).status).toBe(403);
    expect((await upload(t, site, { origin: 'https://other.example.test' })).status).toBe(401);
    // A capability for another registered site must not authorize this one.
    expect((await upload(t, site, { token: otherSite.token })).status).toBe(401);
    expect(
      (await upload(t, otherSite, { origin: site.origin, token: otherSite.token })).status,
    ).toBe(401);
    expect((await upload(t, site, { contentType: 'text/plain' })).status).toBe(415);
    expect((await upload(t, site, { contentType: null })).status).toBe(415);
    expect((await upload(t, site, { contentEncoding: 'gzip' })).status).toBe(415);
    expect((await upload(t, site, { uploadId: null })).status).toBe(400);
    expect((await upload(t, site, { uploadId: 'not-a-uuid' })).status).toBe(400);
    expect((await upload(t, site, { body: new Uint8Array(0) })).status).toBe(400);

    for (const response of [
      await upload(t, site, { token: null }),
      await upload(t, site, { contentType: 'text/plain' }),
      await upload(t, site, { uploadId: 'not-a-uuid' }),
      await upload(t, site, { body: new Uint8Array(0) }),
    ]) {
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe(site.origin);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(await response.json()).toEqual({ error: 'Upload rejected.' });
    }

    expect(await storedFileCount(t)).toBe(0);
    expect(seed.orgId).not.toBe(otherSeed.orgId);
  });

  test('rejects a capability after its site or organization is removed', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-revoke', role: 'admin' });

    expect((await upload(t, site, { uploadId: uuid(500) })).status).toBe(201);

    await callerFor(t, seed).mutation(api.embeds.remove, {
      id: site.embedId,
      expectedOrgId: seed.orgId,
    });
    expect((await upload(t, site, { uploadId: uuid(501) })).status).toBe(401);
    // The already-queued source still belongs to the tenant and is readable by
    // its processor. Revocation stops new uploads; it does not rewrite history.
    expect(await captureRowCount(t)).toBe(1);

    const revived = await setupSite(t, seed, { origin: site.origin });
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'organization', where: [{ field: '_id', value: seed.orgId }] },
      });
    });
    expect((await upload(t, revived, { uploadId: uuid(502) })).status).toBe(401);
  });

  test('enforces the upload cap for a declared or streamed body', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-size', role: 'admin' });

    const declared = await upload(t, site, {
      uploadId: uuid(10),
      body: zipBytes(8),
      contentLength: String(CAPTURE_MAX_UPLOAD_BYTES + 1),
    });
    expect(declared.status).toBe(413);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(CAPTURE_MAX_UPLOAD_BYTES + 1));
        controller.close();
      },
    });
    const streamed = await upload(t, site, {
      uploadId: uuid(11),
      body: stream,
      contentLength: null,
    });
    expect(streamed.status).toBe(413);

    expect(await storedFileCount(t)).toBe(0);
    const listed = await callerFor(t, seed).query(api.captureUploads.listQueued, {
      expectedOrgId: seed.orgId,
    });
    expect(listed).toEqual([]);
  });

  test('bounds queued sources per workspace and still resolves a retry at the cap', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-cap', role: 'admin' });

    const sessionIds: string[] = [];
    const first = await upload(t, site, { uploadId: uuid(100), body: zipBytes(16) });
    expect(first.status).toBe(201);
    sessionIds.push((await first.json()).sessionId);
    for (let index = 1; index < CAPTURE_QUEUE_LIMIT; index++) {
      const response = await upload(t, site, { uploadId: uuid(100 + index), body: zipBytes(16) });
      expect(response.status).toBe(201);
      sessionIds.push((await response.json()).sessionId);
    }
    expect(await storedFileCount(t)).toBe(CAPTURE_QUEUE_LIMIT);

    const over = await upload(t, site, { uploadId: uuid(999), body: zipBytes(16) });
    expect(over.status).toBe(429);
    expect(await storedFileCount(t)).toBe(CAPTURE_QUEUE_LIMIT);

    const retry = await upload(t, site, { uploadId: uuid(100), body: zipBytes(16) });
    expect(retry.status).toBe(200);
    expect(await storedFileCount(t)).toBe(CAPTURE_QUEUE_LIMIT);

    // An expired row no longer consumes the cap even before cleanup runs.
    await setExpired(t, sessionIds[0]!);
    const afterExpiry = await upload(t, site, { uploadId: uuid(1000), body: zipBytes(16) });
    expect(afterExpiry.status).toBe(201);
    expect(
      await callerFor(t, seed).query(api.captureUploads.listQueued, {
        expectedOrgId: seed.orgId,
      }),
    ).toHaveLength(CAPTURE_QUEUE_LIMIT);
  });

  test('keeps the live cap with an expired backlog and never stores over-cap or duplicate bytes', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-backlog', role: 'admin' });

    const now = Date.now();
    const expiredBacklog = 45;
    for (let index = 0; index < expiredBacklog; index++) {
      await seedQueuedRow(t, {
        orgId: seed.orgId,
        uploadId: uuid(5000 + index),
        sessionId: `cap_expired_${index.toString().padStart(20, '0')}`,
        createdAt: now - 8 * 24 * 60 * 60 * 1000 + index,
        expiresAt: now - 24 * 60 * 60 * 1000 + index,
      });
    }
    // A newer expired row would occupy the old newest-first scan and hide a
    // live upload; the live-range index must exclude it before the bound.
    await seedQueuedRow(t, {
      orgId: seed.orgId,
      uploadId: uuid(5500),
      sessionId: 'cap_expired_newest_0000',
      createdAt: now + 1_000,
      expiresAt: now - 500,
    });

    const expiredRows = expiredBacklog + 1;
    expect(await storedFileCount(t)).toBe(expiredRows);
    expect(
      await callerFor(t, seed).query(api.captureUploads.listQueued, {
        expectedOrgId: seed.orgId,
      }),
    ).toEqual([]);

    const liveSessionIds: string[] = [];
    const liveUploadIds: string[] = [];
    for (let index = 0; index < CAPTURE_QUEUE_LIMIT; index++) {
      const uploadId = uuid(100 + index);
      const response = await upload(t, site, { uploadId, body: zipBytes(16) });
      expect(response.status).toBe(201);
      liveUploadIds.push(uploadId);
      liveSessionIds.push((await response.json()).sessionId);
    }

    const fullFileIds = await storedFileIds(t);
    expect(fullFileIds).toHaveLength(expiredRows + CAPTURE_QUEUE_LIMIT);
    const fullRows = await captureRowCount(t);
    expect(fullRows).toBe(expiredRows + CAPTURE_QUEUE_LIMIT);

    const listed = await callerFor(t, seed).query(api.captureUploads.listQueued, {
      expectedOrgId: seed.orgId,
    });
    expect(listed).toHaveLength(CAPTURE_QUEUE_LIMIT);
    expect(listed.map((row) => row.sessionId).sort()).toEqual([...liveSessionIds].sort());

    // The HTTP route refuses the 21st live source without storing bytes.
    const over = await upload(t, site, { uploadId: uuid(999), body: zipBytes(16) });
    expect(over.status).toBe(429);
    expect(await storedFileIds(t)).toEqual(fullFileIds);
    expect(await captureRowCount(t)).toBe(fullRows);

    // `reserveUpload` runs before the action stores anything, so a direct
    // over-cap call proves the decision happens without touching storage.
    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        uploadId: uuid(998),
        sizeBytes: 16,
      }),
    ).toEqual({ kind: 'limit' });
    expect(await storedFileIds(t)).toEqual(fullFileIds);
    expect(await captureRowCount(t)).toBe(fullRows);

    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        uploadId: liveUploadIds[0]!,
        sizeBytes: 64,
      }),
    ).toEqual({ kind: 'duplicate', sessionId: liveSessionIds[0] });
    expect(await storedFileIds(t)).toEqual(fullFileIds);
    expect(await captureRowCount(t)).toBe(fullRows);

    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        uploadId: 'not-a-uuid',
        sizeBytes: 16,
      }),
    ).toEqual({ kind: 'rejected' });
    expect(await storedFileIds(t)).toEqual(fullFileIds);
    expect(await captureRowCount(t)).toBe(fullRows);

    // Expiring one live row frees exactly one slot while the whole expired
    // backlog is still waiting for cleanup.
    await setExpired(t, liveSessionIds[0]!);
    const afterExpiry = await upload(t, site, { uploadId: uuid(1000), body: zipBytes(16) });
    expect(afterExpiry.status).toBe(201);

    // The bounded indexed cleanup reaps the backlog and leaves 20 live rows.
    expect(await t.mutation(internal.captureUploads.cleanupExpired, {})).toBe(expiredRows + 1);
    expect(await storedFileCount(t)).toBe(CAPTURE_QUEUE_LIMIT);
  });

  test('serializes concurrent uploads so the live cap cannot be exceeded', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-cap-race', role: 'admin' });

    for (let index = 0; index < CAPTURE_QUEUE_LIMIT - 1; index++) {
      const response = await upload(t, site, { uploadId: uuid(200 + index), body: zipBytes(16) });
      expect(response.status).toBe(201);
    }
    expect(await storedFileCount(t)).toBe(CAPTURE_QUEUE_LIMIT - 1);

    const [left, right] = await Promise.all([
      upload(t, site, { uploadId: uuid(300), body: zipBytes(16) }),
      upload(t, site, { uploadId: uuid(301), body: zipBytes(16) }),
    ]);
    expect([left.status, right.status].sort()).toEqual([201, 429]);
    expect(await storedFileCount(t)).toBe(CAPTURE_QUEUE_LIMIT);
    expect(
      await callerFor(t, seed).query(api.captureUploads.listQueued, {
        expectedOrgId: seed.orgId,
      }),
    ).toHaveLength(CAPTURE_QUEUE_LIMIT);
  });

  test('defers an in-flight duplicate without storing and resolves the stable retry', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-in-flight', role: 'admin' });

    const reservation = await t.mutation(internal.captureUploads.reserveUpload, {
      orgId: seed.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId: uuid(70),
      sizeBytes: 32,
    });
    expect(reservation.kind).toBe('reserved');
    if (reservation.kind !== 'reserved') {
      throw new Error('expected a reservation');
    }
    expect(await storedFileCount(t)).toBe(0);

    const pending = await upload(t, site, { uploadId: uuid(70), body: zipBytes(32) });
    expect(pending.status).toBe(409);
    expect(pending.headers.get('Retry-After')).toBe('1');
    expect(pending.headers.get('Access-Control-Allow-Origin')).toBe(site.origin);
    expect(pending.headers.get('Access-Control-Expose-Headers')).toBe(
      'X-Highlite-Upload-Id, Retry-After',
    );
    expect(await pending.json()).toEqual({ error: 'Upload rejected.' });
    expect(await storedFileCount(t)).toBe(0);

    // Simulate the first request finishing its storage and finalize step.
    const storageId = await t.run(
      async (ctx) => await ctx.storage.store(new Blob([zipBytes(32)], { type: 'application/zip' })),
    );
    expect(
      await t.mutation(internal.captureUploads.finalizeUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        reservationId: reservation.reservationId,
        storageId,
      }),
    ).toEqual({ kind: 'created', sessionId: reservation.sessionId });

    const retry = await upload(t, site, { uploadId: uuid(70), body: zipBytes(48) });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({
      sessionId: reservation.sessionId,
      status: 'queued',
    });
    expect(await storedFileCount(t)).toBe(1);
  });

  test('counts live reservations toward the cap until they expire', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, {
      slug: 'capture-reservation-cap',
      role: 'admin',
    });

    const first = await t.mutation(internal.captureUploads.reserveUpload, {
      orgId: seed.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId: uuid(400),
      sizeBytes: 16,
    });
    expect(first.kind).toBe('reserved');
    if (first.kind !== 'reserved') {
      throw new Error('expected a reservation');
    }
    for (let index = 1; index < CAPTURE_QUEUE_LIMIT; index++) {
      expect(
        (
          await t.mutation(internal.captureUploads.reserveUpload, {
            orgId: seed.orgId,
            embedId: site.embedId,
            origin: site.origin,
            uploadId: uuid(400 + index),
            sizeBytes: 16,
          })
        ).kind,
      ).toBe('reserved');
    }
    expect(await storedFileCount(t)).toBe(0);
    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        uploadId: uuid(420),
        sizeBytes: 16,
      }),
    ).toEqual({ kind: 'limit' });

    // An expired reservation releases its slot before cleanup runs.
    await t.run(async (ctx) => {
      await ctx.db.patch(first.reservationId, { expiresAt: Date.now() - 1_000 });
    });
    expect(
      (
        await t.mutation(internal.captureUploads.reserveUpload, {
          orgId: seed.orgId,
          embedId: site.embedId,
          origin: site.origin,
          uploadId: uuid(421),
          sizeBytes: 16,
        })
      ).kind,
    ).toBe('reserved');
  });

  test('revalidates the site inside reservation and finalize', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-revalidate', role: 'admin' });

    // Wrong origin or organization in the transaction cannot reuse a valid
    // capability's site association.
    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: 'https://other.example.test',
        uploadId: uuid(600),
        sizeBytes: 16,
      }),
    ).toEqual({ kind: 'rejected' });
    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: 'org_other',
        embedId: site.embedId,
        origin: site.origin,
        uploadId: uuid(601),
        sizeBytes: 16,
      }),
    ).toEqual({ kind: 'rejected' });

    const reservation = await t.mutation(internal.captureUploads.reserveUpload, {
      orgId: seed.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId: uuid(602),
      sizeBytes: 16,
    });
    if (reservation.kind !== 'reserved') {
      throw new Error('expected a reservation');
    }
    const storageId = await t.run(
      async (ctx) => await ctx.storage.store(new Blob([zipBytes(16)], { type: 'application/zip' })),
    );

    await callerFor(t, seed).mutation(api.embeds.remove, {
      id: site.embedId,
      expectedOrgId: seed.orgId,
    });
    expect(
      await t.mutation(internal.captureUploads.finalizeUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        reservationId: reservation.reservationId,
        storageId,
      }),
    ).toEqual({ kind: 'retry' });
    expect(await storedFileCount(t)).toBe(0);
  });

  test('records the resolved site on capture rows through finalize and processing', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, {
      slug: 'capture-site-persist',
      role: 'admin',
    });
    const reservation = await t.mutation(internal.captureUploads.reserveUpload, {
      orgId: seed.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId: uuid(610),
      sizeBytes: 16,
    });
    if (reservation.kind !== 'reserved') {
      throw new Error('expected a reservation');
    }
    const reserved = await t.run(
      async (ctx) => await ctx.db.get('captureUploads', reservation.reservationId),
    );
    expect(reserved?.embedId).toBe(site.embedId);

    const storageId = await t.run(
      async (ctx) => await ctx.storage.store(new Blob([zipBytes(16)], { type: 'application/zip' })),
    );
    expect(
      await t.mutation(internal.captureUploads.finalizeUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        reservationId: reservation.reservationId,
        storageId,
      }),
    ).toEqual({ kind: 'created', sessionId: reservation.sessionId });
    const queued = await t.run(
      async (ctx) => await ctx.db.get('captureUploads', reservation.reservationId),
    );
    expect(queued?.embedId).toBe(site.embedId);
    expect(queued?.status).toBe('queued');

    expect(
      await t.mutation(internal.captureUploads.recordProcessingOutcome, {
        orgId: seed.orgId,
        sessionId: reservation.sessionId,
        status: 'processed',
      }),
    ).toEqual({ kind: 'recorded' });
    const processed = await t.run(
      async (ctx) => await ctx.db.get('captureUploads', reservation.reservationId),
    );
    expect(processed?.embedId).toBe(site.embedId);
    expect(processed?.status).toBe('processed');
  });

  test('persists the site for a wildcard-origin upload', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, {
      slug: 'capture-site-wildcard',
      role: 'admin',
      origin: 'https://*.example.test',
    });
    const response = await upload(t, site, {
      uploadId: uuid(620),
      origin: 'https://app.example.test',
    });
    expect(response.status).toBe(201);
    const { sessionId } = await response.json();
    const row = await t.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      return rows.find((candidate) => candidate.sessionId === sessionId) ?? null;
    });
    expect(row?.embedId).toBe(site.embedId);
    expect(row?.status).toBe('queued');
  });

  test('finalizes a legacy reservation with the verified site and processes legacy rows', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, {
      slug: 'capture-site-legacy',
      role: 'admin',
    });
    const sessionId = 'cap_legacy_reserved_00000001';
    const now = Date.now();
    const reservationId = await t.run(async (ctx) =>
      ctx.db.insert('captureUploads', {
        orgId: seed.orgId,
        uploadId: uuid(630),
        sessionId,
        status: 'reserved',
        sizeBytes: 16,
        createdAt: now,
        expiresAt: now + 60_000,
      }),
    );
    const storageId = await t.run(
      async (ctx) => await ctx.storage.store(new Blob([zipBytes(16)], { type: 'application/zip' })),
    );
    expect(
      await t.mutation(internal.captureUploads.finalizeUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        reservationId,
        storageId,
      }),
    ).toEqual({ kind: 'created', sessionId });
    const finalized = await t.run(async (ctx) => await ctx.db.get('captureUploads', reservationId));
    expect(finalized?.embedId).toBe(site.embedId);
    expect(finalized?.status).toBe('queued');
    expect(
      await t.mutation(internal.captureUploads.recordProcessingOutcome, {
        orgId: seed.orgId,
        sessionId,
        status: 'processed',
      }),
    ).toEqual({ kind: 'recorded' });

    const legacyUploadId = uuid(631);
    const legacySessionId = 'cap_legacy_queued_00000001';
    await seedQueuedRow(t, {
      orgId: seed.orgId,
      uploadId: legacyUploadId,
      sessionId: legacySessionId,
      createdAt: now,
      expiresAt: now + 60_000,
      sizeBytes: 8,
    });
    // Legacy duplicate idempotency is unchanged: an old row has no site key.
    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        uploadId: legacyUploadId,
        sizeBytes: 8,
      }),
    ).toEqual({ kind: 'duplicate', sessionId: legacySessionId });
    expect(
      await t.mutation(internal.captureUploads.recordProcessingOutcome, {
        orgId: seed.orgId,
        sessionId: legacySessionId,
        status: 'processed',
      }),
    ).toEqual({ kind: 'recorded' });
    const legacy = await t.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      return rows.find((candidate) => candidate.sessionId === legacySessionId) ?? null;
    });
    expect(legacy?.status).toBe('processed');
    expect(legacy?.embedId).toBeUndefined();
  });

  test('fails closed on duplicate and finalize site mismatches', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, {
      slug: 'capture-site-mismatch',
      role: 'admin',
    });
    const other = await setupSite(t, seed, { origin: 'https://other-site.example.test' });
    const uploadId = uuid(640);
    const first = await upload(t, site, { uploadId, body: zipBytes(24) });
    expect(first.status).toBe(201);
    const { sessionId } = await first.json();

    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        uploadId,
        sizeBytes: 24,
      }),
    ).toEqual({ kind: 'duplicate', sessionId });
    expect(
      await t.mutation(internal.captureUploads.reserveUpload, {
        orgId: seed.orgId,
        embedId: other.embedId,
        origin: other.origin,
        uploadId,
        sizeBytes: 24,
      }),
    ).toEqual({ kind: 'rejected' });

    const reservation = await t.mutation(internal.captureUploads.reserveUpload, {
      orgId: seed.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId: uuid(641),
      sizeBytes: 16,
    });
    if (reservation.kind !== 'reserved') {
      throw new Error('expected a reservation');
    }
    const storageId = await t.run(
      async (ctx) => await ctx.storage.store(new Blob([zipBytes(16)], { type: 'application/zip' })),
    );
    const beforeFiles = await storedFileCount(t);
    expect(
      await t.mutation(internal.captureUploads.finalizeUpload, {
        orgId: seed.orgId,
        embedId: other.embedId,
        origin: other.origin,
        reservationId: reservation.reservationId,
        storageId,
      }),
    ).toEqual({ kind: 'retry' });
    expect(await storedFileCount(t)).toBe(beforeFiles - 1);
    const row = await t.run(
      async (ctx) => await ctx.db.get('captureUploads', reservation.reservationId),
    );
    expect(row?.status).toBe('reserved');
    expect(row?.embedId).toBe(site.embedId);
    expect(row?.storageId).toBeUndefined();
  });

  test('compensates failed storage and reaps a file that outlived its reservation', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-compensate', role: 'admin' });

    const abandoned = await t.mutation(internal.captureUploads.reserveUpload, {
      orgId: seed.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId: uuid(80),
      sizeBytes: 16,
    });
    if (abandoned.kind !== 'reserved') {
      throw new Error('expected a reservation');
    }
    const abandonedStorage = await t.run(
      async (ctx) => await ctx.storage.store(new Blob([zipBytes(16)], { type: 'application/zip' })),
    );
    expect(
      await t.mutation(internal.captureUploads.abandonUpload, {
        orgId: seed.orgId,
        reservationId: abandoned.reservationId,
        storageId: abandonedStorage,
      }),
    ).toBe(true);
    expect(await storedFileCount(t)).toBe(0);
    expect(await t.run(async (ctx) => await ctx.db.get(abandoned.reservationId))).toBeNull();

    const released = await t.mutation(internal.captureUploads.reserveUpload, {
      orgId: seed.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId: uuid(81),
      sizeBytes: 16,
    });
    if (released.kind !== 'reserved') {
      throw new Error('expected a reservation');
    }
    expect(
      await t.mutation(internal.captureUploads.releaseReservation, {
        orgId: seed.orgId,
        reservationId: released.reservationId,
      }),
    ).toBe(true);
    expect(await t.run(async (ctx) => await ctx.db.get(released.reservationId))).toBeNull();

    // A file whose reservation expired before finalize is deleted rather than
    // left behind; a failed delete would leave the attached handle for the
    // indexed cleanup.
    const expired = await t.mutation(internal.captureUploads.reserveUpload, {
      orgId: seed.orgId,
      embedId: site.embedId,
      origin: site.origin,
      uploadId: uuid(82),
      sizeBytes: 16,
    });
    if (expired.kind !== 'reserved') {
      throw new Error('expected a reservation');
    }
    const expiredStorage = await t.run(
      async (ctx) => await ctx.storage.store(new Blob([zipBytes(16)], { type: 'application/zip' })),
    );
    await t.run(async (ctx) => {
      await ctx.db.patch(expired.reservationId, { expiresAt: Date.now() - 1_000 });
    });
    expect(
      await t.mutation(internal.captureUploads.finalizeUpload, {
        orgId: seed.orgId,
        embedId: site.embedId,
        origin: site.origin,
        reservationId: expired.reservationId,
        storageId: expiredStorage,
      }),
    ).toEqual({ kind: 'retry' });
    expect(await storedFileCount(t)).toBe(0);
    expect(await t.run(async (ctx) => await ctx.db.get(expired.reservationId))).toBeNull();
  });

  test('fails closed on missing or malformed signing configuration', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'capture-config', role: 'admin' });

    vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', '');
    expect((await upload(t, site, { uploadId: uuid(20) })).status).toBe(503);

    stubSigningEnv('too-short');
    expect((await upload(t, site, { uploadId: uuid(21) })).status).toBe(503);

    stubSigningEnv('A'.repeat(42));
    expect((await upload(t, site, { uploadId: uuid(22) })).status).toBe(503);

    // A token minted with a different key is just as invalid as a random one.
    stubSigningEnv(`${SIGNING_SECRET}x`);
    expect((await upload(t, site, { uploadId: uuid(23) })).status).toBe(401);
    expect(await storedFileCount(t)).toBe(0);
  });

  test('accepts a token only for its own key, origin, and organization', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'capture-binding', role: 'admin' });
    const parsed = parseCaptureCapability(site.token);
    if (parsed === null) {
      throw new Error('expected a canonical capability');
    }

    const foreignMac = `${'A'.repeat(43)}`;
    expect((await upload(t, site, { token: `s1_${parsed.publicKey}_${foreignMac}` })).status).toBe(
      401,
    );
    expect(
      (await upload(t, site, { token: `s1_pk_other_site_0000000000000000_${parsed.mac}` })).status,
    ).toBe(401);
    expect((await upload(t, site)).status).toBe(201);
  });
});

describe('capture upload listQueued', () => {
  test('requires live membership and returns only the caller own tenant', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-list', role: 'member' });

    expect(
      await errorCode(t.query(api.captureUploads.listQueued, { expectedOrgId: seed.orgId })),
    ).toBe('unauthenticated');

    const caller = callerFor(t, seed);
    expect(
      await errorCode(caller.query(api.captureUploads.listQueued, { expectedOrgId: 'org_other' })),
    ).toBe('workspace_changed');

    const other = await setupCapture(t, { slug: 'capture-list-other', role: 'admin' });
    expect(
      await callerFor(t, other.seed).query(api.captureUploads.listQueued, {
        expectedOrgId: other.seed.orgId,
      }),
    ).toEqual([]);

    const missingMember = await seedTenant(t, { slug: 'capture-list-missing', role: 'member' });
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'member', where: [{ field: '_id', value: missingMember.memberId }] },
      });
    });
    expect(
      await errorCode(
        callerFor(t, missingMember).query(api.captureUploads.listQueued, {
          expectedOrgId: missingMember.orgId,
        }),
      ),
    ).toBe('forbidden');

    // One upload per tenant; each tenant sees only its own source and labels.
    expect(
      (
        await upload(t, site, {
          uploadId: uuid(30),
          metadataHeader: encodeSessionMetadataHeader({ tenant: 'first', env: 'prod' })!,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await upload(t, other.site, {
          uploadId: uuid(31),
          metadataHeader: encodeSessionMetadataHeader({ tenant: 'second', env: 'prod' })!,
        })
      ).status,
    ).toBe(201);

    const own = await caller.query(api.captureUploads.listQueued, { expectedOrgId: seed.orgId });
    expect(own).toHaveLength(1);
    expect(own[0]!.metadata).toEqual({ tenant: 'first', env: 'prod' });
    const otherOwn = await callerFor(t, other.seed).query(api.captureUploads.listQueued, {
      expectedOrgId: other.seed.orgId,
    });
    expect(otherOwn).toHaveLength(1);
    expect(otherOwn[0]!.metadata).toEqual({ tenant: 'second', env: 'prod' });
    expect(own[0]!.sessionId).not.toBe(otherOwn[0]!.sessionId);
    expect(JSON.stringify(own)).not.toContain(seed.orgId);
    expect(JSON.stringify(own)).not.toContain(other.seed.orgId);
  });

  test('reads the caller own queue without a deployment organization pin', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-list-unpinned', role: 'member' });
    expect((await upload(t, site, { uploadId: uuid(32) })).status).toBe(201);

    // The processor pin is not part of this read; the validated session is.
    vi.stubEnv('HIGHLITE_CAPTURE_ORG_ID', '');
    vi.stubEnv('HIGHLITE_CAPTURE_PROCESSOR_TOKEN', '');

    const listed = await callerFor(t, seed).query(api.captureUploads.listQueued, {
      expectedOrgId: seed.orgId,
    });
    expect(listed).toHaveLength(1);
    expect(listed[0]!.status).toBe('queued');
  });
});

describe('capture source processor route', () => {
  test('requires the processor token, pins the organization, and returns raw bytes', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-source', role: 'admin' });

    const body = zipBytes(256);
    const response = await upload(t, site, { uploadId: uuid(40), body });
    const payload = await response.json();

    const downloaded = await source(t, payload.sessionId);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get('Content-Type')).toBe('application/zip');
    expect(downloaded.headers.get('Cache-Control')).toBe('no-store');
    expect(downloaded.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(downloaded.headers.get('Access-Control-Allow-Credentials')).toBeNull();
    expect(downloaded.headers.get('Content-Disposition')).toContain(payload.sessionId);
    expect(new Uint8Array(await downloaded.arrayBuffer())).toEqual(body);

    expect((await source(t, payload.sessionId, { token: null })).status).toBe(401);
    expect((await source(t, payload.sessionId, { token: 'wrong' })).status).toBe(401);
    expect((await source(t, payload.sessionId, { origin: ORIGIN })).status).toBe(403);
    // The browser capability must never read a source.
    expect((await source(t, payload.sessionId, { token: site.token })).status).toBe(401);
    expect((await source(t, 'not-a-session')).status).toBe(400);
    expect((await source(t, payload.sessionId, { ids: [] })).status).toBe(400);
    expect(
      (await source(t, payload.sessionId, { ids: [payload.sessionId, payload.sessionId] })).status,
    ).toBe(400);
    expect((await source(t, 'cap_aaaaaaaaaaaaaaaaaaaaaaaa')).status).toBe(404);

    // The processor stays on its explicit workspace pin; a different pin does
    // not silently widen to the uploading tenant.
    stubProcessorEnv('org_other');
    expect((await source(t, payload.sessionId)).status).toBe(404);
    expect(seed.orgId).not.toBe('org_other');
  });

  test('fails closed for missing configuration and a reused signing key', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-source-config', role: 'admin' });
    const response = await upload(t, site, { uploadId: uuid(41) });
    const payload = await response.json();

    vi.stubEnv('HIGHLITE_CAPTURE_PROCESSOR_TOKEN', '');
    expect((await source(t, payload.sessionId)).status).toBe(503);

    stubProcessorEnv(seed.orgId, 'too-short');
    expect((await source(t, payload.sessionId)).status).toBe(503);

    // The signing key and the processor token must stay independent.
    stubProcessorEnv(seed.orgId, SIGNING_SECRET);
    expect((await source(t, payload.sessionId)).status).toBe(503);
  });

  test('expires sources on read, excludes them from lists, and deletes files', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'capture-expiry', role: 'admin' });

    const first = await upload(t, site, { uploadId: uuid(50), body: zipBytes(32) });
    const firstPayload = await first.json();
    expect(await storedFileCount(t)).toBe(1);

    await setExpired(t, firstPayload.sessionId);
    expect(
      await callerFor(t, seed).query(api.captureUploads.listQueued, {
        expectedOrgId: seed.orgId,
      }),
    ).toEqual([]);
    expect((await source(t, firstPayload.sessionId)).status).toBe(404);
    expect(await storedFileCount(t)).toBe(0);
    expect(await t.run(async (ctx) => await ctx.db.query('captureUploads').collect())).toEqual([]);

    // The same retry key may be reused after expiry and creates a new source.
    const again = await upload(t, site, { uploadId: uuid(50), body: zipBytes(48) });
    expect(again.status).toBe(201);
    expect((await again.json()).sessionId).not.toBe(firstPayload.sessionId);
    expect(await storedFileCount(t)).toBe(1);
  });

  test('indexed cleanup removes expired rows and their storage files in a bounded batch', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'capture-cleanup', role: 'admin' });

    const sessionIds: string[] = [];
    for (let index = 0; index < 3; index++) {
      const response = await upload(t, site, { uploadId: uuid(60 + index), body: zipBytes(16) });
      expect(response.status).toBe(201);
      sessionIds.push((await response.json()).sessionId);
    }
    expect(await storedFileCount(t)).toBe(3);

    for (const sessionId of sessionIds) {
      await setExpired(t, sessionId);
    }

    expect(await t.mutation(internal.captureUploads.cleanupExpired, {})).toBe(3);
    expect(await storedFileCount(t)).toBe(0);
    expect(await t.run(async (ctx) => await ctx.db.query('captureUploads').collect())).toEqual([]);
  });
});

describe('hosted capture processing', () => {
  const processorHeaders = { Authorization: `Bearer ${PROCESSOR_TOKEN}` };
  const workPath = '/api/capture-upload/work';

  function finish(
    t: Test,
    id: string,
    status: string,
    headers = processorHeaders,
    options: { leaseToken?: string; failureClass?: string } = {},
  ) {
    const query = new URLSearchParams({ id, status });
    if (options.failureClass !== undefined) query.set('class', options.failureClass);
    return t.fetch(`/api/capture-upload/outcome?${query.toString()}`, {
      method: 'POST',
      headers: {
        ...headers,
        ...(options.leaseToken !== undefined
          ? { 'X-Highlite-Processor-Lease': options.leaseToken }
          : {}),
      },
    });
  }

  function claim(t: Test, headers: Record<string, string> = processorHeaders) {
    return t.fetch('/api/capture-upload/claim', { method: 'POST', headers });
  }

  async function claimed(t: Test) {
    const response = await claim(t);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const payload = (await response.json()) as {
      job: { sessionId: string; expiresAt: number; leaseToken: string; attempt: number } | null;
    };
    return payload.job;
  }

  async function captureRow(t: Test, sessionId: string) {
    return await t.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      return rows.find((row) => row.sessionId === sessionId) ?? null;
    });
  }

  test('discovers existing jobs for the pin and acknowledges only that tenant, idempotently', async () => {
    const t = newTest();
    const primary = await setupCapture(t, { slug: 'hosted-primary', role: 'member' });
    const other = await setupCapture(t, { slug: 'hosted-other', role: 'admin' });
    stubProcessorEnv(primary.seed.orgId);
    const { sessionId } = await (await upload(t, primary.site)).json();
    const foreign = (await (await upload(t, other.site)).json()).sessionId;
    const auth = { headers: processorHeaders };
    const work = await t.fetch(workPath, auth);
    expect(work.status).toBe(200);
    expect(work.headers.get('Cache-Control')).toBe('no-store');
    expect(work.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect(await work.json()).toEqual({ jobs: [{ sessionId, expiresAt: expect.any(Number) }] });
    expect((await t.fetch(workPath)).status).toBe(401);
    expect(
      (await t.fetch(workPath, { headers: { ...processorHeaders, Origin: ORIGIN } })).status,
    ).toBe(403);
    expect(
      (await finish(t, sessionId, 'processed', { Authorization: `Bearer ${primary.site.token}` }))
        .status,
    ).toBe(401);
    expect((await finish(t, foreign, 'processed')).status).toBe(404);
    expect((await finish(t, sessionId, 'queued')).status).toBe(400);

    const args = { expectedOrgId: primary.seed.orgId, sessionId };
    const member = callerFor(t, primary.seed);
    expect(await member.query(api.captureUploads.canReadProcessed, args)).toBe(false);
    expect((await finish(t, sessionId, 'processed')).status).toBe(204);
    expect((await finish(t, sessionId, 'processed')).status).toBe(204);
    expect((await finish(t, sessionId, 'failed')).status).toBe(404);
    expect(await (await t.fetch(workPath, auth)).json()).toEqual({ jobs: [] });
    expect(await storedFileCount(t)).toBe(1); // only the other workspace's source
    expect((await source(t, sessionId)).status).toBe(404);
    expect(
      await member.query(api.captureUploads.listQueued, { expectedOrgId: primary.seed.orgId }),
    ).toEqual([]);
    expect(
      await member.query(api.captureUploads.listProcessingResults, {
        expectedOrgId: primary.seed.orgId,
      }),
    ).toEqual([
      {
        sessionId,
        status: 'processed',
        createdAt: expect.any(Number),
        expiresAt: expect.any(Number),
        metadata: {},
      },
    ]);
    expect(await member.query(api.captureUploads.canReadProcessed, args)).toBe(true);
    expect(
      await callerFor(t, other.seed).query(api.captureUploads.canReadProcessed, {
        ...args,
        expectedOrgId: other.seed.orgId,
      }),
    ).toBe(false);
    expect(await errorCode(t.query(api.captureUploads.canReadProcessed, args))).toBe(
      'unauthenticated',
    );
    expect(
      await errorCode(
        member.query(api.captureUploads.canReadProcessed, {
          ...args,
          expectedOrgId: other.seed.orgId,
        }),
      ),
    ).toBe('workspace_changed');

    const duplicate = await upload(t, primary.site);
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toEqual({ sessionId, status: 'queued' });
    expect(await storedFileCount(t)).toBe(1);
    await setExpired(t, sessionId);
    expect(await member.query(api.captureUploads.canReadProcessed, args)).toBe(false);
    expect(
      await member.query(api.captureUploads.listProcessingResults, {
        expectedOrgId: primary.seed.orgId,
      }),
    ).toEqual([]);

    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'member', where: [{ field: '_id', value: primary.seed.memberId }] },
      });
    });
    expect(await errorCode(member.query(api.captureUploads.canReadProcessed, args))).toBe(
      'forbidden',
    );
  });

  test('reports terminal invalid input without granting access to artifacts', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'hosted-failure', role: 'member' });
    const { sessionId } = await (await upload(t, site)).json();
    expect((await finish(t, sessionId, 'failed')).status).toBe(204);
    const caller = callerFor(t, seed);
    const results = await caller.query(api.captureUploads.listProcessingResults, {
      expectedOrgId: seed.orgId,
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ sessionId, status: 'failed' });
    expect(
      await caller.query(api.captureUploads.canReadProcessed, {
        expectedOrgId: seed.orgId,
        sessionId,
      }),
    ).toBe(false);
    expect(await storedFileCount(t)).toBe(0);
  });

  test('stops serving queued work after the pinned organization is deleted', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'hosted-deleted-org', role: 'owner' });
    const { sessionId } = await (await upload(t, site)).json();
    await t.run(async (ctx) => {
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: { model: 'organization', where: [{ field: '_id', value: seed.orgId }] },
      });
    });
    expect(await (await t.fetch(workPath, { headers: processorHeaders })).json()).toEqual({
      jobs: [],
    });
    expect((await source(t, sessionId)).status).toBe(404);
  });

  test('claims one job atomically and rejects a stale source or outcome token', async () => {
    const t = newTest();
    const { seed, site } = await setupCapture(t, { slug: 'hosted-claim', role: 'member' });
    const { sessionId } = await (await upload(t, site)).json();

    expect((await claim(t, {})).status).toBe(401);
    expect((await claim(t, { ...processorHeaders, Origin: ORIGIN })).status).toBe(403);
    expect((await t.fetch(`${workPath}?extra=1`, { headers: processorHeaders })).status).toBe(400);
    expect(
      (
        await t.fetch('/api/capture-upload/claim?extra=1', {
          method: 'POST',
          headers: processorHeaders,
        })
      ).status,
    ).toBe(400);

    const first = await claimed(t);
    expect(first).toMatchObject({ sessionId, attempt: 1 });
    expect(first!.leaseToken).toMatch(/^clm_/);
    expect(first!.expiresAt).toBeGreaterThan(Date.now());

    // A live lease holds the row out of discovery and out of a second claim,
    // but the legacy read-only work route still reports no job.
    expect(await claimed(t)).toBeNull();
    expect(await (await t.fetch(workPath, { headers: processorHeaders })).json()).toEqual({
      jobs: [],
    });

    // A worker without the current lease cannot read the source.
    expect((await source(t, sessionId, { token: null })).status).toBe(401);
    const noLeaseSource = await t.fetch(`/api/capture-upload/source?id=${sessionId}`, {
      headers: processorHeaders,
    });
    expect(noLeaseSource.status).toBe(409);
    const wrongLeaseSource = await t.fetch(`/api/capture-upload/source?id=${sessionId}`, {
      headers: {
        ...processorHeaders,
        'X-Highlite-Processor-Lease': 'clm_aaaaaaaaaaaaaaaaaaaaaaaa',
      },
    });
    expect(wrongLeaseSource.status).toBe(409);
    const leasedSource = await t.fetch(`/api/capture-upload/source?id=${sessionId}`, {
      headers: {
        ...processorHeaders,
        'X-Highlite-Processor-Lease': first!.leaseToken,
      },
    });
    expect(leasedSource.status).toBe(200);

    // A stale outcome cannot overwrite the current claim.
    expect(
      (
        await finish(t, sessionId, 'processed', processorHeaders, {
          leaseToken: 'clm_aaaaaaaaaaaaaaaaaaaaaaaa',
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await finish(t, sessionId, 'processed', processorHeaders, {
          leaseToken: first!.leaseToken,
        })
      ).status,
    ).toBe(204);
    expect(await claimed(t)).toBeNull();
    expect(await storedFileCount(t)).toBe(0);
    expect(await captureRow(t, sessionId)).toMatchObject({ status: 'processed' });
    expect(seed.orgId).toBeTruthy();
  });

  test('recovers an expired claim with a new token and rejects the abandoned worker', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'hosted-recover', role: 'member' });
    const { sessionId } = await (await upload(t, site)).json();

    const first = await claimed(t);
    expect(first).not.toBeNull();
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      const row = rows.find((candidate) => candidate.sessionId === sessionId)!;
      await ctx.db.patch(row._id, { processorLeaseExpiresAt: Date.now() - 1 });
    });

    const second = await claimed(t);
    expect(second).toMatchObject({ sessionId, attempt: 2 });
    expect(second!.leaseToken).not.toBe(first!.leaseToken);

    expect(
      (
        await finish(t, sessionId, 'processed', processorHeaders, {
          leaseToken: first!.leaseToken,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await finish(t, sessionId, 'processed', processorHeaders, {
          leaseToken: second!.leaseToken,
        })
      ).status,
    ).toBe(204);
  });

  test('persists bounded exponential backoff and terminal classification', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'hosted-backoff', role: 'member' });
    const { sessionId } = await (await upload(t, site)).json();

    const job = await claimed(t);
    expect(job).not.toBeNull();
    expect(
      (
        await finish(t, job!.sessionId, 'retry', processorHeaders, {
          leaseToken: job!.leaseToken,
          failureClass: 'asr',
        })
      ).status,
    ).toBe(204);
    const afterRetry = await captureRow(t, job!.sessionId);
    expect(afterRetry).toMatchObject({
      status: 'queued',
      processorAttempts: 1,
      processorRetryCount: 1,
      processorLastFailureClass: 'asr',
    });
    expect(afterRetry?.processorClaimToken).toBe(job!.leaseToken);
    expect(afterRetry?.processorLeaseExpiresAt).toBeUndefined();
    const firstDelay = afterRetry!.processorNextAttemptAt! - Date.now();
    expect(firstDelay).toBeGreaterThan(0);
    expect(firstDelay).toBeLessThanOrEqual(60_000);

    // A persisted deadline hides the row from both work and claim until it
    // passes; the attempt count is not reset by a processor restart.
    expect(await claimed(t)).toBeNull();
    expect(await (await t.fetch(workPath, { headers: processorHeaders })).json()).toEqual({
      jobs: [],
    });

    // During backoff the released claim token is already expired, and a
    // previously claimed row never accepts a tokenless caller again.
    expect((await source(t, sessionId, { token: null })).status).toBe(401);
    const tokenlessSource = await t.fetch(`/api/capture-upload/source?id=${sessionId}`, {
      headers: processorHeaders,
    });
    expect(tokenlessSource.status).toBe(409);
    const oldTokenSource = await t.fetch(`/api/capture-upload/source?id=${sessionId}`, {
      headers: {
        ...processorHeaders,
        'X-Highlite-Processor-Lease': job!.leaseToken,
      },
    });
    expect(oldTokenSource.status).toBe(409);
    expect(
      (
        await finish(t, sessionId, 'processed', processorHeaders, {
          leaseToken: job!.leaseToken,
        })
      ).status,
    ).toBe(409);
    expect((await finish(t, sessionId, 'processed', processorHeaders)).status).toBe(409);
    expect(await captureRow(t, sessionId)).toMatchObject({ status: 'queued' });
    expect(await storedFileCount(t)).toBe(1);

    await t.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      const row = rows.find((candidate) => candidate.sessionId === sessionId)!;
      await ctx.db.patch(row._id, { processorNextAttemptAt: Date.now() - 1 });
    });
    const retryJob = await claimed(t);
    expect(retryJob).toMatchObject({ sessionId, attempt: 2 });

    expect(
      (
        await finish(t, retryJob!.sessionId, 'retry', processorHeaders, {
          leaseToken: retryJob!.leaseToken,
          failureClass: 'source',
        })
      ).status,
    ).toBe(204);
    const afterSecondRetry = await captureRow(t, job!.sessionId);
    expect(afterSecondRetry).toMatchObject({
      processorRetryCount: 2,
      processorClaimToken: retryJob!.leaseToken,
    });
    const secondDelay = afterSecondRetry!.processorNextAttemptAt! - Date.now();
    expect(secondDelay).toBeGreaterThan(firstDelay);
    expect(secondDelay).toBeLessThanOrEqual(120_000);

    // Stale and malformed retry reports are rejected without changing the row.
    expect(
      (
        await finish(t, retryJob!.sessionId, 'retry', processorHeaders, {
          leaseToken: 'clm_aaaaaaaaaaaaaaaaaaaaaaaa',
          failureClass: 'source',
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await finish(t, retryJob!.sessionId, 'bad-status', processorHeaders, {
          leaseToken: retryJob!.leaseToken,
          failureClass: 'unknown',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await finish(t, retryJob!.sessionId, 'retry', processorHeaders, {
          leaseToken: retryJob!.leaseToken,
          failureClass: 'unknown',
        })
      ).status,
    ).toBe(400);

    // A terminal result still removes the source and does not enter the retry
    // path. The attempt count remains diagnostic until the row expires.
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      const row = rows.find((candidate) => candidate.sessionId === sessionId)!;
      await ctx.db.patch(row._id, { processorNextAttemptAt: Date.now() - 1 });
    });
    const terminalJob = await claimed(t);
    expect(terminalJob).toMatchObject({ sessionId, attempt: 3 });
    expect(
      (
        await finish(t, terminalJob!.sessionId, 'failed', processorHeaders, {
          leaseToken: terminalJob!.leaseToken,
        })
      ).status,
    ).toBe(204);
    expect(await captureRow(t, sessionId)).toMatchObject({
      status: 'failed',
      processorAttempts: 3,
    });
    expect(await storedFileCount(t)).toBe(0);
    expect(await claimed(t)).toBeNull();
  });

  test('bounds explicit retries without spending the budget on reclaims', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'hosted-retry-budget', role: 'member' });
    const { sessionId } = await (await upload(t, site)).json();

    // An expired lease is reclaimable and must not count as a job-specific
    // failure. Do it twice before the first explicit retry report.
    let job = await claimed(t);
    for (let reclaim = 0; reclaim < 2; reclaim++) {
      await t.run(async (ctx) => {
        const rows = await ctx.db.query('captureUploads').collect();
        const row = rows.find((candidate) => candidate.sessionId === sessionId)!;
        await ctx.db.patch(row._id, { processorLeaseExpiresAt: Date.now() - 1 });
      });
      job = await claimed(t);
      expect(job).not.toBeNull();
      expect((await captureRow(t, sessionId))?.processorRetryCount).toBeUndefined();
    }

    for (let attempt = 1; attempt <= CAPTURE_MAX_TRANSIENT_RETRIES; attempt++) {
      expect(
        (
          await finish(t, sessionId, 'retry', processorHeaders, {
            leaseToken: job!.leaseToken,
            failureClass: 'asr',
          })
        ).status,
      ).toBe(204);
      const row = await captureRow(t, sessionId);
      expect(row?.processorRetryCount).toBe(attempt);
      if (attempt === CAPTURE_MAX_TRANSIENT_RETRIES) {
        expect(row).toMatchObject({ status: 'failed' });
        expect(row?.storageId).toBeUndefined();
        expect(row?.processorClaimToken).toBeUndefined();
        expect(await storedFileCount(t)).toBe(0);
        expect(await claimed(t)).toBeNull();
        break;
      }
      expect(row?.status).toBe('queued');
      await t.run(async (ctx) => {
        const rows = await ctx.db.query('captureUploads').collect();
        const candidate = rows.find((row) => row.sessionId === sessionId)!;
        await ctx.db.patch(candidate._id, { processorNextAttemptAt: Date.now() - 1 });
      });
      job = await claimed(t);
      expect(job).not.toBeNull();
    }
  });

  test('skips malformed IDs and expiry instead of blocking claim or work', async () => {
    const t = newTest();
    const { seed } = await setupCapture(t, { slug: 'hosted-malformed', role: 'member' });
    const now = Date.now();
    const sessionId = 'cap_valid_malformed_queue_0001';

    // More malformed rows than the live queue cap must not hide a valid row.
    for (let index = 0; index < 25; index++) {
      await seedQueuedRow(t, {
        orgId: seed.orgId,
        uploadId: uuid(900 + index),
        sessionId: `not-a-capture-session-${index}`,
        createdAt: now + index,
        expiresAt: now + 60_000 + index,
      });
    }
    await seedQueuedRow(t, {
      orgId: seed.orgId,
      uploadId: uuid(950),
      sessionId: 'cap_expired_but_malformed_expiry',
      createdAt: now,
      expiresAt: 0,
    });
    await seedQueuedRow(t, {
      orgId: seed.orgId,
      uploadId: uuid(951),
      sessionId,
      createdAt: now + 100,
      expiresAt: now + 120_000,
    });

    const work = await t.fetch(workPath, { headers: processorHeaders });
    expect(work.status).toBe(200);
    expect((await work.json()).jobs).toEqual([{ sessionId, expiresAt: now + 120_000 }]);

    const job = await claimed(t);
    expect(job).toMatchObject({ sessionId, attempt: 1 });
    expect(job!.leaseToken).toMatch(/^clm_/);
  });
});

interface SharedProcessorClaimJob {
  sessionId: string;
  expiresAt: number;
  leaseToken: string;
  attempt: number;
}

interface SharedProcessorOutcome {
  name: string;
  status: string;
  class: string | null;
}

interface SharedProcessorRecovery {
  lease: {
    reclaimAttempt: number;
    expiredLeaseOutcomeHttp: number;
    replacementOutcomeHttp: number;
    staleSourceHttp: number;
  };
  retry: {
    classes: string[];
    delaysMs: number[];
    terminalAt: number;
    acceptedHttp: number;
    lostAckHttp: number;
    reclaimDoesNotConsumeBudget: boolean;
  };
  backoff: { baseMs: number; maxMs: number; maxTransientRetries: number };
}

const PROCESSOR_CLAIM_SUITE = JSON.parse(processorClaimJson) as {
  contract: string;
  version: number;
  valid: Array<{
    name: string;
    response: { job: SharedProcessorClaimJob | null };
    expectJob: SharedProcessorClaimJob | null;
  }>;
  invalid: Array<{ name: string }>;
};

const PROCESSOR_OUTCOME_SUITE = JSON.parse(processorOutcomeJson) as {
  contract: string;
  version: number;
  outcomes: SharedProcessorOutcome[];
  invalidRequests: Array<{ name: string; query: string; httpStatus: number }>;
};

const PROCESSOR_RECOVERY_SUITE = JSON.parse(processorRecoveryJson) as SharedProcessorRecovery;

const RAW_UPLOAD_SUITE = JSON.parse(rawUploadJson) as {
  contract: string;
  version: number;
  valid: Array<{
    name: string;
    httpStatus: number;
    body: { sessionId: string; status: string };
    expect: { sessionId: string; status: string };
  }>;
};

describe('shared processor contract fixtures', () => {
  const processorHeaders = { Authorization: `Bearer ${PROCESSOR_TOKEN}` };

  function claim(t: Test) {
    return t.fetch('/api/capture-upload/claim', {
      method: 'POST',
      headers: processorHeaders,
    });
  }

  async function claimed(t: Test) {
    const response = await claim(t);
    expect(response.status).toBe(200);
    return (await response.json()) as { job: SharedProcessorClaimJob | null };
  }

  function finish(t: Test, id: string, status: string, leaseToken: string, failureClass?: string) {
    const query = new URLSearchParams({ id, status });
    if (failureClass !== undefined) query.set('class', failureClass);
    return t.fetch(`/api/capture-upload/outcome?${query.toString()}`, {
      method: 'POST',
      headers: {
        ...processorHeaders,
        'X-Highlite-Processor-Lease': leaseToken,
      },
    });
  }

  async function captureRow(t: Test, sessionId: string) {
    return await t.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      return rows.find((row) => row.sessionId === sessionId) ?? null;
    });
  }

  test('emits the versioned claim and upload response shapes', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'shared-shapes', role: 'member' });

    expect(PROCESSOR_CLAIM_SUITE.contract).toBe('processor-claim');
    expect(PROCESSOR_CLAIM_SUITE.version).toBe(1);
    expect(RAW_UPLOAD_SUITE.contract).toBe('raw-upload');
    expect(RAW_UPLOAD_SUITE.version).toBe(1);

    const created = await upload(t, site, { uploadId: uuid(701) });
    const createdBody = (await created.json()) as { sessionId: string; status: string };
    const firstTemplate = RAW_UPLOAD_SUITE.valid[0]!;
    expect(created.status).toBe(firstTemplate.httpStatus);
    expect(createdBody.status).toBe(firstTemplate.expect.status);
    expect(createdBody.sessionId).toMatch(/^cap_/);

    const duplicate = await upload(t, site, { uploadId: uuid(701) });
    const duplicateTemplate = RAW_UPLOAD_SUITE.valid[1]!;
    expect(duplicate.status).toBe(duplicateTemplate.httpStatus);
    expect(await duplicate.json()).toEqual({
      sessionId: createdBody.sessionId,
      status: duplicateTemplate.expect.status,
    });

    const first = await claimed(t);
    const claimTemplate = PROCESSOR_CLAIM_SUITE.valid[0]!.expectJob!;
    expect(first.job).not.toBeNull();
    expect(Object.keys(first.job!).sort()).toEqual(Object.keys(claimTemplate).sort());
    expect(first.job!.attempt).toBe(claimTemplate.attempt);
    expect(first.job!.sessionId).toBe(createdBody.sessionId);
    expect(first.job!.leaseToken).toMatch(/^clm_[A-Za-z0-9_-]{20,64}$/);
    expect(first.job!.expiresAt).toBeGreaterThan(Date.now());

    expect((await claimed(t)).job).toBeNull();
  });

  for (const example of PROCESSOR_OUTCOME_SUITE.outcomes) {
    test(`accepts the shared outcome ${example.name}`, async () => {
      const t = newTest();
      const { site } = await setupCapture(t, {
        slug: `shared-outcome-${example.name.replaceAll(' ', '-')}`,
        role: 'member',
      });
      const { sessionId } = await (await upload(t, site)).json();
      const job = (await claimed(t)).job!;
      const response = await finish(
        t,
        sessionId,
        example.status,
        job.leaseToken,
        example.class ?? undefined,
      );
      expect(response.status).toBe(204);
    });
  }

  test('rejects every invalid outcome query in the shared fixture', async () => {
    stubProcessorEnv('org_contract_invalid');
    const t = newTest();
    expect(PROCESSOR_OUTCOME_SUITE.contract).toBe('processor-outcome');

    for (const example of PROCESSOR_OUTCOME_SUITE.invalidRequests) {
      const response = await t.fetch(`/api/capture-upload/outcome?${example.query}`, {
        method: 'POST',
        headers: processorHeaders,
      });
      expect(response.status, example.name).toBe(example.httpStatus);
    }
  });

  test('recovers a claim and retry exactly as the versioned fixture describes', async () => {
    const t = newTest();
    const { site } = await setupCapture(t, { slug: 'shared-recovery', role: 'member' });
    const { sessionId } = await (await upload(t, site)).json();
    const recovery = PROCESSOR_RECOVERY_SUITE;

    expect(recovery.backoff.baseMs).toBe(15_000);
    expect(recovery.backoff.maxMs).toBe(3_600_000);
    expect(recovery.retry.delaysMs).toEqual(
      Array.from({ length: recovery.retry.delaysMs.length }, (_, index) =>
        captureRetryDelayMs(index + 1),
      ),
    );

    const first = (await claimed(t)).job!;
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      const row = rows.find((candidate) => candidate.sessionId === sessionId)!;
      await ctx.db.patch(row._id, { processorLeaseExpiresAt: Date.now() - 1 });
    });
    const second = (await claimed(t)).job!;
    expect(second.attempt).toBe(recovery.lease.reclaimAttempt);
    expect(second.leaseToken).not.toBe(first.leaseToken);
    expect((await finish(t, sessionId, 'processed', first.leaseToken)).status).toBe(
      recovery.lease.expiredLeaseOutcomeHttp,
    );
    const staleSource = await t.fetch(`/api/capture-upload/source?id=${sessionId}`, {
      headers: {
        ...processorHeaders,
        'X-Highlite-Processor-Lease': first.leaseToken,
      },
    });
    expect(staleSource.status).toBe(recovery.lease.staleSourceHttp);
    expect((await finish(t, sessionId, 'processed', second.leaseToken)).status).toBe(
      recovery.lease.replacementOutcomeHttp,
    );

    const retryT = newTest();
    const retryCapture = await setupCapture(retryT, { slug: 'shared-retry', role: 'member' });
    const retrySession = (await (await upload(retryT, retryCapture.site)).json()).sessionId;
    const retryJob = (await claimed(retryT)).job!;
    expect((await finish(retryT, retrySession, 'retry', retryJob.leaseToken, 'asr')).status).toBe(
      recovery.retry.acceptedHttp,
    );
    const afterRetry = await captureRow(retryT, retrySession);
    expect(afterRetry).toMatchObject({
      status: 'queued',
      processorRetryCount: 1,
      processorLastFailureClass: 'asr',
    });
    const firstDelay = afterRetry!.processorNextAttemptAt! - Date.now();
    expect(firstDelay).toBeGreaterThan(0);
    expect(firstDelay).toBeLessThanOrEqual(recovery.retry.delaysMs[0]!);

    // A lost acknowledgement is retried with the released lease and must not
    // consume budget or move the persisted deadline.
    expect((await finish(retryT, retrySession, 'retry', retryJob.leaseToken, 'asr')).status).toBe(
      recovery.retry.lostAckHttp,
    );
    expect((await captureRow(retryT, retrySession))?.processorRetryCount).toBe(1);
    expect((await claimed(retryT)).job).toBeNull();

    await retryT.run(async (ctx) => {
      const rows = await ctx.db.query('captureUploads').collect();
      const row = rows.find((candidate) => candidate.sessionId === retrySession)!;
      await ctx.db.patch(row._id, { processorNextAttemptAt: Date.now() - 1 });
    });
    const retryAgain = (await claimed(retryT)).job!;
    expect(retryAgain.attempt).toBe(2);
    expect(
      (await finish(retryT, retrySession, 'retry', retryAgain.leaseToken, 'source')).status,
    ).toBe(recovery.retry.acceptedHttp);
    const afterSecondRetry = await captureRow(retryT, retrySession);
    expect(afterSecondRetry?.processorRetryCount).toBe(2);
    const secondDelay = afterSecondRetry!.processorNextAttemptAt! - Date.now();
    expect(secondDelay).toBeGreaterThan(firstDelay);
    expect(secondDelay).toBeLessThanOrEqual(recovery.retry.delaysMs[1]!);
    expect(new Set(recovery.retry.classes)).toEqual(
      new Set(['source', 'asr', 'artifact', 'internal']),
    );
    expect(recovery.retry.terminalAt).toBe(CAPTURE_MAX_TRANSIENT_RETRIES);
  });
});
