import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { IntegrationConnection } from '@/features/integrations/types';
import {
  REVIEWED_ISSUE_DISCLOSURE,
  REVIEWED_ISSUE_FLOW_STEPS,
  reviewedIssueDraftDirty,
  reviewedIssuePreviewFor,
  reviewedIssueSavedConnectionIds,
  reviewedIssueSelectionReady,
  reviewedIssueConnections,
  savedAutomationMode,
} from './reviewed-issue-model';
import type { ReviewedIssuePreview, SessionAutomationDraft } from './types';

function connection(
  id: string,
  providerId = 'mcp_docs',
  state: IntegrationConnection['state'] = 'connected',
  config: Record<string, string> = {},
): IntegrationConnection {
  return {
    _id: id as Id<'integrations'>,
    providerId,
    label: id,
    config,
    state,
    hasSecret: true,
    lastCheckedAt: null,
    lastErrorCode: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function draft(overrides: Partial<SessionAutomationDraft> = {}): SessionAutomationDraft {
  return {
    revision: 3,
    prompt: '',
    modelId: null,
    toolIds: [],
    reviewedIssue: true,
    connectionIds: ['mcp_docs' as Id<'integrations'>],
    ...overrides,
  };
}

function preview(overrides: Partial<ReviewedIssuePreview> = {}): ReviewedIssuePreview {
  return {
    connectionId: 'mcp_docs' as Id<'integrations'>,
    destination: 'https://issues.example.test/project',
    toolName: 'create_issue',
    version: 1,
    connectionName: 'Docs tracker',
    approvalToken: 'opaque-approval-token',
    ...overrides,
  };
}

const connections = [connection('mcp_docs'), connection('mcp_other')];

function previewArgs(overrides: Partial<Parameters<typeof reviewedIssuePreviewFor>[0]> = {}) {
  return {
    draft: draft(),
    preview: preview(),
    connectionIds: ['mcp_docs' as Id<'integrations'>],
    observedRevision: 3,
    dirty: false,
    remoteChanged: false,
    connections,
    ...overrides,
  };
}

describe('reviewed issue mode selection', () => {
  it('defaults to prompt mode and reads a saved reviewed revision', () => {
    expect(savedAutomationMode({})).toBe('prompt');
    expect(savedAutomationMode({ reviewedIssue: false })).toBe('prompt');
    expect(savedAutomationMode({ reviewedIssue: true })).toBe('reviewed');
  });

  it('accepts exactly one connected MCP connection', () => {
    expect(reviewedIssueSelectionReady(['mcp_docs'], connections)).toBe(true);
    expect(reviewedIssueSelectionReady([], connections)).toBe(false);
    expect(reviewedIssueSelectionReady(['mcp_docs', 'mcp_other'], connections)).toBe(false);
    expect(
      reviewedIssueSelectionReady(['openai_ready'], [connection('openai_ready', 'openai')]),
    ).toBe(false);
    expect(
      reviewedIssueSelectionReady(['mcp_broken'], [connection('mcp_broken', 'mcp_docs', 'error')]),
    ).toBe(false);
    expect(reviewedIssueSelectionReady(['mcp_missing'], connections)).toBe(false);
  });

  it('keeps workspace-added MCP endpoints out of the reviewed connector list', () => {
    const mixed = [
      connection('mcp_reviewed', 'mcp_issues'),
      connection('mcp_custom', 'mcp_custom', 'connected', { url: 'https://mcp.example.test' }),
      connection('mcp_oauth', 'mcp_oauth', 'connected', {
        url: 'https://mcp.example.test',
        tokenEndpoint: 'https://auth.example.test/token',
      }),
      connection('mcp_broken', 'mcp_issues', 'error'),
      // A catalog server may legitimately use an id that looks workspace-added.
      connection('mcp_catalog_oauth', 'mcp_oauth'),
    ];

    expect(reviewedIssueConnections(mixed).map(({ _id }) => _id)).toEqual([
      'mcp_reviewed',
      'mcp_broken',
      'mcp_catalog_oauth',
    ]);
    expect(reviewedIssueSelectionReady(['mcp_custom'], mixed)).toBe(false);
    expect(reviewedIssueSelectionReady(['mcp_oauth'], mixed)).toBe(false);
    expect(reviewedIssueSelectionReady(['mcp_catalog_oauth'], mixed)).toBe(true);
  });

  it('marks prompt revisions and changed reviewed selections as dirty', () => {
    expect(reviewedIssueDraftDirty(['mcp_docs'], draft())).toBe(false);
    expect(reviewedIssueDraftDirty(['mcp_other'], draft())).toBe(true);
    expect(reviewedIssueDraftDirty([], draft())).toBe(true);
    expect(reviewedIssueDraftDirty(['mcp_docs', 'mcp_other'], draft())).toBe(true);
    expect(reviewedIssueDraftDirty(['mcp_docs'], draft({ reviewedIssue: false }))).toBe(true);
    expect(reviewedIssueDraftDirty(['mcp_docs'], draft({ connectionIds: [] }))).toBe(true);
    expect(
      reviewedIssueDraftDirty(
        ['mcp_docs'],
        draft({ connectionIds: ['a', 'b'] as Id<'integrations'>[] }),
      ),
    ).toBe(true);
  });

  it('reads the single saved connector through connectionIds or the legacy toolIds fallback', () => {
    expect(reviewedIssueSavedConnectionIds(draft())).toEqual(['mcp_docs']);
    expect(
      reviewedIssueSavedConnectionIds(
        draft({ connectionIds: undefined, toolIds: ['mcp_docs' as Id<'integrations'>] }),
      ),
    ).toEqual(['mcp_docs']);
    expect(reviewedIssueSavedConnectionIds(draft({ reviewedIssue: false }))).toEqual([]);
    expect(
      reviewedIssueSavedConnectionIds(
        draft({ connectionIds: undefined, toolIds: ['a', 'b'] as Id<'integrations'>[] }),
      ),
    ).toHaveLength(2);
  });
});

describe('reviewed issue approval preview', () => {
  it('accepts only a clean saved reviewed revision with a matching exact preview', () => {
    expect(reviewedIssuePreviewFor(previewArgs())).toMatchObject({
      approvalToken: 'opaque-approval-token',
    });

    expect(reviewedIssuePreviewFor(previewArgs({ dirty: true }))).toBeNull();
    expect(reviewedIssuePreviewFor(previewArgs({ remoteChanged: true }))).toBeNull();
    expect(reviewedIssuePreviewFor(previewArgs({ observedRevision: 2 }))).toBeNull();
    expect(
      reviewedIssuePreviewFor(previewArgs({ draft: draft({ reviewedIssue: false }) })),
    ).toBeNull();
    expect(reviewedIssuePreviewFor(previewArgs({ draft: draft({ revision: 0 }) }))).toBeNull();
    expect(reviewedIssuePreviewFor(previewArgs({ preview: null }))).toBeNull();
    expect(
      reviewedIssuePreviewFor(
        previewArgs({ preview: preview({ connectionId: 'mcp_other' as Id<'integrations'> }) }),
      ),
    ).toBeNull();
  });

  it('accepts the legacy toolIds mirror when connectionIds is absent', () => {
    expect(
      reviewedIssuePreviewFor(
        previewArgs({
          draft: draft({ connectionIds: undefined, toolIds: ['mcp_docs' as Id<'integrations'>] }),
        }),
      ),
    ).toMatchObject({ connectionId: 'mcp_docs' });
  });

  it('requires the saved revision to contain the same single connection', () => {
    expect(
      reviewedIssuePreviewFor(previewArgs({ connectionIds: ['mcp_other' as Id<'integrations'>] })),
    ).toBeNull();
    expect(
      reviewedIssuePreviewFor(
        previewArgs({
          connectionIds: ['mcp_docs', 'mcp_other'] as Id<'integrations'>[],
        }),
      ),
    ).toBeNull();
    expect(
      reviewedIssuePreviewFor(previewArgs({ draft: draft({ connectionIds: [] }) })),
    ).toBeNull();
    expect(
      reviewedIssuePreviewFor(
        previewArgs({ draft: draft({ connectionIds: ['mcp_other'] as Id<'integrations'>[] }) }),
      ),
    ).toBeNull();
  });

  it('rejects a disconnected connector or incomplete preview data', () => {
    expect(
      reviewedIssuePreviewFor(
        previewArgs({ connections: [connection('mcp_docs', 'mcp_docs', 'error')] }),
      ),
    ).toBeNull();
    expect(
      reviewedIssuePreviewFor(previewArgs({ preview: preview({ approvalToken: '  ' }) })),
    ).toBeNull();
    expect(
      reviewedIssuePreviewFor(previewArgs({ preview: preview({ destination: '' }) })),
    ).toBeNull();
    expect(
      reviewedIssuePreviewFor(previewArgs({ preview: preview({ toolName: ' ' }) })),
    ).toBeNull();
    expect(
      reviewedIssuePreviewFor(previewArgs({ preview: preview({ connectionName: '' }) })),
    ).toBeNull();
    expect(reviewedIssuePreviewFor(previewArgs({ preview: preview({ version: 0 }) }))).toBeNull();
    expect(reviewedIssuePreviewFor(previewArgs({ preview: preview({ version: 1.5 }) }))).toBeNull();
  });
});

describe('reviewed issue flow copy', () => {
  it('states the fixed three-step flow and its limits', () => {
    expect(REVIEWED_ISSUE_FLOW_STEPS).toHaveLength(3);
    expect(REVIEWED_ISSUE_FLOW_STEPS[0].title).toMatch(/processed capture/i);

    const text = REVIEWED_ISSUE_FLOW_STEPS.map((step) => `${step.title} ${step.detail}`).join(' ');
    expect(text).toMatch(/blank check/i);
    expect(text).toMatch(/captions/i);
    expect(text).toMatch(/narration/i);
    expect(text).toMatch(/create one issue/i);
    expect(text).toMatch(/connector/i);
    expect(text).toMatch(/tool/i);
    expect(text).toMatch(/pinned destination/i);
  });

  it('discloses external retention, no model, and no other action', () => {
    expect(REVIEWED_ISSUE_DISCLOSURE).toMatch(/issue tracker/i);
    expect(REVIEWED_ISSUE_DISCLOSURE).toMatch(/may be retained/i);
    expect(REVIEWED_ISSUE_DISCLOSURE).toMatch(/no model/i);
    expect(REVIEWED_ISSUE_DISCLOSURE).toMatch(/no other action/i);
  });
});
