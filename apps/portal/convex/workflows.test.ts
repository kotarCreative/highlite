import { convexTest } from 'convex-test';
import type { UserIdentity } from 'convex/server';
import { ConvexError } from 'convex/values';
import type { GenericId as Id } from 'convex/values';
import { describe, expect, test } from 'vitest';

import { api, components } from './_generated/api';
import betterAuthSchema from './betterAuth/schema';
import schema from './schema';
import type { WorkflowGraph, WorkflowNode } from './automations/workflowPolicy';

const modules = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./betterAuth/**']);
const authModules = import.meta.glob(['./betterAuth/**/*.ts', '!./betterAuth/**/*.test.ts']);

const ISSUER = 'https://convex.test';
const SECRET_SENTINEL = 'ciphertext-that-must-never-return';

function identity(claims: Record<string, unknown>): Partial<UserIdentity> {
  return { issuer: ISSUER, ...claims } as Partial<UserIdentity>;
}

function newTest() {
  const t = convexTest(schema, modules);
  t.registerComponent('betterAuth', betterAuthSchema, authModules);
  return t;
}

type Test = ReturnType<typeof newTest>;

type SeededTenant = {
  userId: string;
  orgId: string;
  sessionId: string;
};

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
          activeOrganizationId: organization._id,
        },
      },
    });

    return { userId: user._id, orgId: organization._id, sessionId: session._id };
  });
}

/** Add a second organization membership and a session for an existing user. */
async function addOrganizationForUser(
  t: Test,
  options: { userId: string; slug: string; role?: string },
): Promise<{ orgId: string; sessionId: string }> {
  return await t.run(async (ctx) => {
    const now = Date.now();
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
          userId: options.userId,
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
          userId: options.userId,
          activeOrganizationId: organization._id,
        },
      },
    });
    return { orgId: organization._id, sessionId: session._id };
  });
}

/** Add a session for an existing user, optionally with an active organization. */
async function addSession(
  t: Test,
  options: { userId: string; token: string; activeOrganizationId?: string },
): Promise<string> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const session = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'session',
        data: {
          expiresAt: now + 60 * 60 * 1000,
          token: options.token,
          createdAt: now,
          updatedAt: now,
          userId: options.userId,
          ...(options.activeOrganizationId === undefined
            ? {}
            : { activeOrganizationId: options.activeOrganizationId }),
        },
      },
    });
    return session._id;
  });
}

/** Create an organization without a membership for the test user. */
async function createOrganizationOnly(t: Test, slug: string): Promise<string> {
  return await t.run(async (ctx) => {
    const organization = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: 'organization',
        data: { name: slug, slug, createdAt: Date.now() },
      },
    });
    return organization._id;
  });
}

function identityFor(t: Test, tenant: SeededTenant) {
  return t.withIdentity(identity({ subject: tenant.userId, sessionId: tenant.sessionId }));
}

function identityForSession(t: Test, userId: string, sessionId: string) {
  return t.withIdentity(identity({ subject: userId, sessionId }));
}

async function errorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError);
    return (error as { data?: { code?: string } }).data?.code;
  }
  throw new Error('Expected the Convex function to reject');
}

async function seedWorkspace(t: Test, orgId: string): Promise<Id<'workspaces'>> {
  return await t.run(async (ctx) =>
    ctx.db.insert('workspaces', {
      orgId,
      createdAt: Date.now(),
      createdBy: 'test',
    }),
  );
}

async function seedConnection(
  t: Test,
  workspaceId: Id<'workspaces'>,
  providerId: string,
): Promise<Id<'integrations'>> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert('integrations', {
      workspaceId,
      providerId,
      label: providerId,
      config: {},
      state: 'connected',
      createdAt: now,
      updatedAt: now,
      createdBy: 'test',
    });
  });
}

const POSITION = { x: 0, y: 0 };

function sessionNode(): WorkflowNode {
  return { id: 'session', position: POSITION };
}

function aiNode(connectionId: Id<'integrations'> | null): WorkflowNode {
  return {
    id: 'ai',
    position: { x: 240, y: 0 },
    connectionId,
    prompt: 'Summarize the problem.',
    outputSchema: '{"type":"object"}',
  };
}

function jiraNode(connectionId: Id<'integrations'> | null): WorkflowNode {
  return {
    id: 'jira',
    position: { x: 480, y: 0 },
    connectionId,
    action: 'create_ticket',
    projectKey: 'EXAMPLE',
    issueType: 'Bug',
    summaryField: 'summary',
    descriptionField: 'description',
    issueKeyField: 'issueKey',
    transitionId: '',
  };
}

function pipelineGraph(
  ai: Id<'integrations'> | null,
  jira: Id<'integrations'> | null,
  name = 'Session to Jira',
): WorkflowGraph {
  return {
    name,
    nodes: [sessionNode(), aiNode(ai), jiraNode(jira)],
    edges: [
      { source: 'session', target: 'ai' },
      { source: 'ai', target: 'jira' },
    ],
  };
}

function emptyGraph(): WorkflowGraph {
  return { name: 'Untitled workflow', nodes: [], edges: [] };
}

describe('workflow draft persistence', () => {
  test('requires an authenticated admin and a live organization', async () => {
    const t = newTest();
    const member = await seedTenant(t, { slug: 'member', role: 'member' });

    expect(await errorCode(t.query(api.workflows.getDraft, { expectedOrgId: member.orgId }))).toBe(
      'unauthenticated',
    );
    expect(
      await errorCode(
        t.mutation(api.workflows.saveDraft, {
          expectedOrgId: member.orgId,
          graph: emptyGraph(),
          revision: 0,
        }),
      ),
    ).toBe('unauthenticated');

    const caller = identityFor(t, member);
    expect(
      await errorCode(caller.query(api.workflows.getDraft, { expectedOrgId: member.orgId })),
    ).toBe('forbidden');
    expect(
      await errorCode(
        caller.mutation(api.workflows.saveDraft, {
          expectedOrgId: member.orgId,
          graph: emptyGraph(),
          revision: 0,
        }),
      ),
    ).toBe('forbidden');
  });

  test('fails closed without an active organization or current membership', async () => {
    const t = newTest();
    const tenant = await seedTenant(t, { slug: 'alpha', role: 'admin' });

    const noOrgSession = await addSession(t, {
      userId: tenant.userId,
      token: 'token-no-org',
    });
    const noOrgCaller = identityForSession(t, tenant.userId, noOrgSession);
    expect(
      await errorCode(noOrgCaller.query(api.workflows.getDraft, { expectedOrgId: tenant.orgId })),
    ).toBe('no_organization');
    expect(
      await errorCode(
        noOrgCaller.mutation(api.workflows.saveDraft, {
          expectedOrgId: tenant.orgId,
          graph: emptyGraph(),
          revision: 0,
        }),
      ),
    ).toBe('no_organization');

    const outsiderOrg = await createOrganizationOnly(t, 'outsider');
    const outsiderSession = await addSession(t, {
      userId: tenant.userId,
      token: 'token-outsider',
      activeOrganizationId: outsiderOrg,
    });
    const outsiderCaller = identityForSession(t, tenant.userId, outsiderSession);
    expect(
      await errorCode(outsiderCaller.query(api.workflows.getDraft, { expectedOrgId: outsiderOrg })),
    ).toBe('forbidden');
    expect(
      await errorCode(
        outsiderCaller.mutation(api.workflows.saveDraft, {
          expectedOrgId: outsiderOrg,
          graph: emptyGraph(),
          revision: 0,
        }),
      ),
    ).toBe('forbidden');

    const invalidCaller = identityForSession(t, tenant.userId, 'missing-session-id');
    expect(
      await errorCode(invalidCaller.query(api.workflows.getDraft, { expectedOrgId: tenant.orgId })),
    ).toBe('unauthenticated');
  });

  test('returns the empty shape and waits on a stale organization assertion', async () => {
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const caller = identityFor(t, admin);

    await expect(
      caller.query(api.workflows.getDraft, { expectedOrgId: admin.orgId }),
    ).resolves.toEqual({ graph: null, revision: 0 });
    await expect(
      caller.query(api.workflows.getDraft, { expectedOrgId: 'org_other' }),
    ).resolves.toBeNull();
    expect(
      await errorCode(
        caller.mutation(api.workflows.saveDraft, {
          expectedOrgId: 'org_other',
          graph: emptyGraph(),
          revision: 0,
        }),
      ),
    ).toBe('workspace_changed');

    const rows = await t.run(async (ctx) => ctx.db.query('workflowDrafts').collect());
    expect(rows).toEqual([]);
    const workspaces = await t.run(async (ctx) => ctx.db.query('workspaces').collect());
    expect(workspaces).toEqual([]);
  });

  test('saves, reads, and monotonically bumps one draft per workspace', async () => {
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const caller = identityFor(t, admin);
    const org = { expectedOrgId: admin.orgId };

    const graph = pipelineGraph(null, null);
    await expect(
      caller.mutation(api.workflows.saveDraft, { ...org, graph, revision: 0 }),
    ).resolves.toEqual({ graph, revision: 1 });
    await expect(caller.query(api.workflows.getDraft, org)).resolves.toEqual({
      graph,
      revision: 1,
    });

    const renamed = { ...graph, name: 'Renamed workflow' };
    await expect(
      caller.mutation(api.workflows.saveDraft, { ...org, graph: renamed, revision: 1 }),
    ).resolves.toEqual({ graph: renamed, revision: 2 });

    expect(
      await errorCode(caller.mutation(api.workflows.saveDraft, { ...org, graph, revision: 1 })),
    ).toBe('workflow_conflict');
    await expect(caller.query(api.workflows.getDraft, org)).resolves.toEqual({
      graph: renamed,
      revision: 2,
    });

    const rows = await t.run(async (ctx) => ctx.db.query('workflowDrafts').collect());
    expect(rows).toHaveLength(1);
  });

  test('persists incomplete drafts but rejects invalid graphs without writing', async () => {
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const caller = identityFor(t, admin);
    const org = { expectedOrgId: admin.orgId };

    const incomplete: WorkflowGraph = {
      name: 'Draft',
      nodes: [aiNode(null)],
      edges: [],
    };
    await expect(
      caller.mutation(api.workflows.saveDraft, { ...org, graph: incomplete, revision: 0 }),
    ).resolves.toEqual({ graph: incomplete, revision: 1 });

    const duplicateNodes: WorkflowGraph = {
      name: 'Draft',
      nodes: [sessionNode(), sessionNode()],
      edges: [],
    };
    const duplicateEdges: WorkflowGraph = {
      name: 'Draft',
      nodes: [sessionNode(), aiNode(null)],
      edges: [
        { source: 'session', target: 'ai' },
        { source: 'session', target: 'ai' },
      ],
    };
    const danglingEdge: WorkflowGraph = {
      name: 'Draft',
      nodes: [aiNode(null)],
      edges: [{ source: 'session', target: 'ai' }],
    };
    const longPrompt = pipelineGraph(null, null);
    const ai = longPrompt.nodes.find((node) => node.id === 'ai');
    if (ai?.id === 'ai') {
      ai.prompt = 'a'.repeat(8_001);
    }

    for (const graph of [
      { ...incomplete, name: '' },
      duplicateNodes,
      duplicateEdges,
      danglingEdge,
      longPrompt,
    ]) {
      expect(
        await errorCode(caller.mutation(api.workflows.saveDraft, { ...org, graph, revision: 1 })),
      ).toBe('invalid_workflow');
    }

    expect(
      await errorCode(
        caller.mutation(api.workflows.saveDraft, {
          ...org,
          graph: incomplete,
          revision: -1,
        }),
      ),
    ).toBe('invalid_workflow');
    expect(
      await errorCode(
        caller.mutation(api.workflows.saveDraft, {
          ...org,
          graph: incomplete,
          revision: 1.5,
        }),
      ),
    ).toBe('invalid_workflow');

    await expect(caller.query(api.workflows.getDraft, org)).resolves.toEqual({
      graph: incomplete,
      revision: 1,
    });
  });

  test('enforces connection ownership and the right kind per step', async () => {
    const t = newTest();
    const alpha = await seedTenant(t, { slug: 'alpha', role: 'admin' });
    const beta = await seedTenant(t, { slug: 'beta', role: 'admin' });
    const alphaWorkspace = await seedWorkspace(t, alpha.orgId);
    const betaWorkspace = await seedWorkspace(t, beta.orgId);
    const alphaAi = await seedConnection(t, alphaWorkspace, 'openai');
    const alphaJira = await seedConnection(t, alphaWorkspace, 'jira');
    const betaAi = await seedConnection(t, betaWorkspace, 'openai');
    const alphaCaller = identityFor(t, alpha);
    const betaCaller = identityFor(t, beta);

    await expect(
      alphaCaller.mutation(api.workflows.saveDraft, {
        expectedOrgId: alpha.orgId,
        graph: pipelineGraph(alphaAi, alphaJira),
        revision: 0,
      }),
    ).resolves.toMatchObject({ revision: 1 });

    await expect(
      betaCaller.query(api.workflows.getDraft, { expectedOrgId: beta.orgId }),
    ).resolves.toEqual({ graph: null, revision: 0 });

    for (const graph of [pipelineGraph(alphaAi, null), pipelineGraph(null, alphaJira)]) {
      expect(
        await errorCode(
          betaCaller.mutation(api.workflows.saveDraft, {
            expectedOrgId: beta.orgId,
            graph,
            revision: 0,
          }),
        ),
      ).toBe('invalid_workflow');
    }

    await expect(
      betaCaller.mutation(api.workflows.saveDraft, {
        expectedOrgId: beta.orgId,
        graph: pipelineGraph(betaAi, null),
        revision: 0,
      }),
    ).resolves.toMatchObject({ revision: 1 });

    // A live workspace connection of the wrong kind is still invalid.
    for (const graph of [pipelineGraph(alphaJira, alphaJira), pipelineGraph(alphaAi, alphaAi)]) {
      expect(
        await errorCode(
          alphaCaller.mutation(api.workflows.saveDraft, {
            expectedOrgId: alpha.orgId,
            graph,
            revision: 1,
          }),
        ),
      ).toBe('invalid_workflow');
    }

    await expect(
      alphaCaller.query(api.workflows.getDraft, { expectedOrgId: alpha.orgId }),
    ).resolves.toMatchObject({ revision: 1 });
  });

  test('keeps a deleted connection visible and repairable without reading its secret', async () => {
    const t = newTest();
    const admin = await seedTenant(t, { slug: 'admin', role: 'admin' });
    const workspace = await seedWorkspace(t, admin.orgId);
    const ai = await seedConnection(t, workspace, 'openai');
    const jira = await seedConnection(t, workspace, 'jira');
    const caller = identityFor(t, admin);
    const org = { expectedOrgId: admin.orgId };

    await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert('integrationSecrets', {
        workspaceId: workspace,
        integrationId: ai,
        providerId: 'openai',
        keyVersion: 'v1',
        iv: 'test-iv',
        ciphertext: SECRET_SENTINEL,
        createdAt: now,
        updatedAt: now,
      });
    });

    const graph = pipelineGraph(ai, jira);
    const saved = await caller.mutation(api.workflows.saveDraft, {
      ...org,
      graph,
      revision: 0,
    });
    expect(JSON.stringify(saved)).not.toContain(SECRET_SENTINEL);

    await t.run(async (ctx) => ctx.db.delete('integrations', ai));

    // The stale selection stays visible so the editor can clear or replace it.
    const stale = await caller.query(api.workflows.getDraft, org);
    expect(stale).toEqual({ graph, revision: 1 });
    expect(JSON.stringify(stale)).not.toContain(SECRET_SENTINEL);

    expect(
      await errorCode(caller.mutation(api.workflows.saveDraft, { ...org, graph, revision: 1 })),
    ).toBe('invalid_workflow');

    const repaired = pipelineGraph(null, jira);
    await expect(
      caller.mutation(api.workflows.saveDraft, { ...org, graph: repaired, revision: 1 }),
    ).resolves.toEqual({ graph: repaired, revision: 2 });

    const replacement = await seedConnection(t, workspace, 'anthropic');
    await expect(
      caller.mutation(api.workflows.saveDraft, {
        ...org,
        graph: pipelineGraph(replacement, jira),
        revision: 2,
      }),
    ).resolves.toMatchObject({ revision: 3 });

    const secret = await t.run(async (ctx) => ctx.db.query('integrationSecrets').first());
    expect(secret?.ciphertext).toBe(SECRET_SENTINEL);
  });

  test('does not let a stale organization assertion reach the switched workspace', async () => {
    const t = newTest();
    const tenant = await seedTenant(t, { slug: 'alpha', role: 'admin' });
    const beta = await addOrganizationForUser(t, {
      userId: tenant.userId,
      slug: 'beta',
      role: 'admin',
    });
    const alphaCaller = identityFor(t, tenant);
    const betaCaller = identityForSession(t, tenant.userId, beta.sessionId);
    const graph = emptyGraph();

    await alphaCaller.mutation(api.workflows.saveDraft, {
      expectedOrgId: tenant.orgId,
      graph,
      revision: 0,
    });

    await expect(
      betaCaller.query(api.workflows.getDraft, { expectedOrgId: tenant.orgId }),
    ).resolves.toBeNull();
    expect(
      await errorCode(
        betaCaller.mutation(api.workflows.saveDraft, {
          expectedOrgId: tenant.orgId,
          graph,
          revision: 1,
        }),
      ),
    ).toBe('workspace_changed');

    await expect(
      betaCaller.query(api.workflows.getDraft, { expectedOrgId: beta.orgId }),
    ).resolves.toEqual({ graph: null, revision: 0 });
    await expect(
      alphaCaller.query(api.workflows.getDraft, { expectedOrgId: tenant.orgId }),
    ).resolves.toEqual({ graph, revision: 1 });
  });
});
