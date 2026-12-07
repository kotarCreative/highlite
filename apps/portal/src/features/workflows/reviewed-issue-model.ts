import type { Id } from '@/features/backend/api';
import type { IntegrationConnection } from '@/features/integrations/types';
import { isConnected, isMcpProviderId, mcpConnections } from './automation-model';
import type { ReviewedIssuePreview, SessionAutomationDraft } from './types';

/**
 * A workspace-supplied endpoint has no operator-pinned issue action, so the
 * backend can never issue an exact reviewed-issue preview for it. Catalog
 * connections carry no endpoint URL config; custom and OAuth connections do.
 * The backend still revalidates the choice.
 */
export function reviewedIssueConnections(
  connections: readonly IntegrationConnection[],
): IntegrationConnection[] {
  return mcpConnections(connections).filter((connection) => connection.config.url === undefined);
}

/** One automation has one mode at a time; the saved revision is authoritative. */
export type AutomationMode = 'prompt' | 'reviewed';

/**
 * Bounded flow shown before a reviewed action is saved. Kept here so the UI and
 * its tests share one exact description instead of restating the guarantees in
 * component copy.
 */
export const REVIEWED_ISSUE_FLOW_STEPS = [
  {
    title: 'Processed capture',
    detail:
      'Starts once for a new portal recording that finished processing successfully after this revision was enabled.',
  },
  {
    title: 'Blank check · bounded captions and narration',
    detail:
      'Stops if the capture has no usable text. Otherwise it reads only bounded captions and narration, never screenshots, audio, the raw ZIP, or host labels.',
  },
  {
    title: 'Create one issue via the exact connector and tool',
    detail:
      'Calls one reviewed connector tool at its pinned destination and creates one issue. It cannot update, comment on, transition, or delete anything else.',
  },
] as const;

/**
 * The disclosure under the flow. The reviewed action has no model turn: the
 * only destination for capture text is the configured issue tracker.
 */
export const REVIEWED_ISSUE_DISCLOSURE =
  'Captions and narration become the issue text sent to the issue tracker and may be retained there under that service’s policy. No model is called, and no other action is possible.';

export function savedAutomationMode(
  draft: Pick<SessionAutomationDraft, 'reviewedIssue'>,
): AutomationMode {
  return draft.reviewedIssue === true ? 'reviewed' : 'prompt';
}

/**
 * The save and enable mutations remain authoritative. This only keeps the form
 * from looking ready with zero, several, disconnected, or non-MCP selections.
 */
export function reviewedIssueSelectionReady(
  connectionIds: readonly string[],
  connections: readonly IntegrationConnection[],
): boolean {
  if (connectionIds.length !== 1) return false;
  const connection = connections.find((candidate) => candidate._id === connectionIds[0]);
  return (
    connection !== undefined &&
    isMcpProviderId(connection.providerId) &&
    connection.config.url === undefined &&
    isConnected(connection)
  );
}

/**
 * The connector ids saved for a reviewed revision.
 *
 * `connectionIds` is the documented field. Until the backend rollout stores it
 * everywhere, a reviewed draft that only echoes the single selected connection
 * through the legacy `toolIds` list is read the same way. Prompt revisions never
 * yield a reviewed selection.
 */
export function reviewedIssueSavedConnectionIds(
  draft: SessionAutomationDraft,
): Id<'integrations'>[] {
  if (draft.reviewedIssue !== true) return [];
  if (draft.connectionIds !== undefined && draft.connectionIds.length > 0) {
    return draft.connectionIds;
  }
  return draft.toolIds;
}

/** True when the local reviewed selection differs from the saved revision. */
export function reviewedIssueDraftDirty(
  connectionIds: readonly string[],
  saved: SessionAutomationDraft,
): boolean {
  if (saved.reviewedIssue !== true) return true;
  const savedIds = reviewedIssueSavedConnectionIds(saved);
  return savedIds.length !== 1 || connectionIds.length !== 1 || savedIds[0] !== connectionIds[0];
}

/**
 * Use an approval preview only when it belongs to the current, clean saved
 * reviewed revision.
 *
 * Any edit (`dirty`), a newer remote draft, a changed mode, a different
 * connection, a disconnected connector, or malformed preview data hides the
 * preview and therefore the enable action. The token is opaque; this module
 * never derives or fabricates one.
 */
export function reviewedIssuePreviewFor(args: {
  draft: SessionAutomationDraft;
  preview: ReviewedIssuePreview | null | undefined;
  connectionIds: readonly Id<'integrations'>[];
  /** Revision currently returned by the overview; it must match the saved one. */
  observedRevision: number;
  dirty: boolean;
  remoteChanged: boolean;
  connections: readonly IntegrationConnection[];
}): ReviewedIssuePreview | null {
  const { draft, preview, connectionIds, observedRevision, dirty, remoteChanged, connections } =
    args;
  if (dirty || remoteChanged || draft.reviewedIssue !== true || draft.revision < 1) return null;
  // A just-saved local revision can briefly lead the subscription. Do not show
  // an older preview token while the overview still describes that draft.
  if (observedRevision !== draft.revision) return null;
  if (!reviewedIssueSelectionReady(connectionIds, connections)) return null;

  const savedIds = reviewedIssueSavedConnectionIds(draft);
  if (savedIds.length !== 1 || savedIds[0] !== connectionIds[0]) return null;
  if (!preview || preview.connectionId !== connectionIds[0]) return null;
  if (
    preview.destination.trim().length === 0 ||
    preview.toolName.trim().length === 0 ||
    preview.connectionName.trim().length === 0 ||
    preview.approvalToken.trim().length === 0
  ) {
    return null;
  }
  if (!Number.isInteger(preview.version) || preview.version < 1) return null;

  return preview;
}
