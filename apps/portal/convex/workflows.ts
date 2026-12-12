import { v } from 'convex/values';
import type { GenericId as Id } from 'convex/values';

import { mutation, query } from './_generated/server';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { appError } from './lib/errors';
import { getIntegrationProvider } from './integrations/integrationProviders';
import { requireAdminForExpectedOrg, requireAdminForExpectedOrgOrNull } from './lib/tenant';
import { validateWorkflowGraph, workflowConnectionIds } from './automations/workflowPolicy';
import type {
  WorkflowConnectionSummary,
  WorkflowDraft,
  WorkflowGraph,
} from './automations/workflowPolicy';
import { workflowDraftValidator, workflowGraphValidator } from './automations/workflowValidators';
import { ensureWorkspace, findWorkspaceByOrgId } from './lib/workspaces';

/**
 * The draft-only Workflow Builder.
 *
 * A workspace owns at most one draft canvas. Reading and saving are
 * admin/owner-only, always resolve the tenant through `convex/lib/tenant.ts`,
 * and never execute a workflow, call a provider, or read a credential. The
 * only connection data consulted is the provider registry (kind and
 * capabilities) plus workspace ownership of the selected `integrations` row.
 */

function findDraft(ctx: QueryCtx | MutationCtx, workspaceId: Id<'workspaces'>) {
  return ctx.db
    .query('workflowDrafts')
    .withIndex('by_workspace', (q) => q.eq('workspaceId', workspaceId))
    .first();
}

/**
 * Resolve the graph's selected connections to their registry summary.
 *
 * A connection is usable only when it belongs to the caller's workspace and
 * its provider is still in the registry. Missing, deleted, foreign, or unknown
 * connections are omitted, so the policy reports the same opaque validation
 * failure and the draft can be repaired by clearing or replacing the choice.
 * `integrationSecrets` is never read.
 */
async function resolveConnections(
  ctx: MutationCtx,
  workspaceId: Id<'workspaces'>,
  graph: WorkflowGraph,
): Promise<Map<string, WorkflowConnectionSummary>> {
  const resolved = new Map<string, WorkflowConnectionSummary>();
  for (const id of workflowConnectionIds(graph)) {
    const integration = await ctx.db.get('integrations', id);
    if (integration === null || integration.workspaceId !== workspaceId) {
      continue;
    }
    const provider = getIntegrationProvider(integration.providerId);
    if (provider === null) {
      continue;
    }
    resolved.set(id, {
      providerId: provider.id,
      capabilities: provider.capabilities,
    });
  }
  return resolved;
}

/**
 * Read the caller's one draft canvas.
 *
 * A stale organization assertion returns `null` so the page waits instead of
 * rendering another workspace's draft. An absent workspace or draft is the
 * empty shape `{ graph: null, revision: 0 }`. A stored graph is returned even
 * when one of its connections has since been deleted, so the editor can clear
 * or replace that selection and save again.
 */
export const getDraft = query({
  args: { expectedOrgId: v.string() },
  returns: v.union(v.null(), workflowDraftValidator),
  handler: async (ctx, args): Promise<WorkflowDraft | null> => {
    const tenant = await requireAdminForExpectedOrgOrNull(ctx, args.expectedOrgId);
    if (tenant === null) {
      return null;
    }

    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    if (workspace === null) {
      return { graph: null, revision: 0 };
    }

    const draft = await findDraft(ctx, workspace._id);
    if (draft === null) {
      return { graph: null, revision: 0 };
    }

    return { graph: draft.graph, revision: draft.revision };
  },
});

/**
 * Save the caller's one draft canvas with optimistic concurrency.
 *
 * The client sends the revision it loaded. A mismatch rejects with
 * `workflow_conflict` before any write; a successful save stores the validated
 * graph and returns it with a monotonically incremented revision. Incomplete
 * graphs are allowed, but a selected connection must be live, workspace-owned,
 * and the right kind for its step.
 */
export const saveDraft = mutation({
  args: {
    expectedOrgId: v.string(),
    graph: workflowGraphValidator,
    revision: v.number(),
  },
  returns: workflowDraftValidator,
  handler: async (ctx, args): Promise<WorkflowDraft> => {
    const tenant = await requireAdminForExpectedOrg(ctx, args.expectedOrgId);
    if (!Number.isSafeInteger(args.revision) || args.revision < 0) {
      return appError('invalid_workflow', 'Reload the saved workflow draft and try again.');
    }

    const workspace = await findWorkspaceByOrgId(ctx, tenant.orgId);
    const existing = workspace === null ? null : await findDraft(ctx, workspace._id);
    const currentRevision = existing?.revision ?? 0;
    if (args.revision !== currentRevision) {
      return appError(
        'workflow_conflict',
        'Another editor saved this workflow first. Reload the saved draft to continue.',
      );
    }

    const connections =
      workspace === null
        ? new Map<string, WorkflowConnectionSummary>()
        : await resolveConnections(ctx, workspace._id, args.graph);
    const graph = validateWorkflowGraph(args.graph, (id) => connections.get(id) ?? null);
    if (!graph.ok) {
      return appError(graph.code, graph.message);
    }

    const now = Date.now();
    const revision = currentRevision + 1;
    const workspaceId = workspace === null ? await ensureWorkspace(ctx, tenant) : workspace._id;

    if (existing === null) {
      await ctx.db.insert('workflowDrafts', {
        workspaceId,
        graph: graph.value,
        revision,
        createdAt: now,
        updatedAt: now,
        updatedBy: tenant.tokenIdentifier,
      });
    } else {
      await ctx.db.patch('workflowDrafts', existing._id, {
        graph: graph.value,
        revision,
        updatedAt: now,
        updatedBy: tenant.tokenIdentifier,
      });
    }

    return { graph: graph.value, revision };
  },
});
