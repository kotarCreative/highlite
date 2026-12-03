import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { IntegrationConnection } from '@/features/integrations/types';
import {
  automationDraftReady,
  connectedAiConnections,
  isAiProviderId,
  isMcpProviderId,
  mcpConnections,
  RUN_STATUS,
  sameIdSet,
  selectedAiConnection,
  toolSelectionLabel,
} from './automation-model';
import type { SessionAutomationRunStatus } from './types';

function connection(
  id: string,
  providerId: string,
  state: IntegrationConnection['state'] = 'connected',
): IntegrationConnection {
  return {
    _id: id as Id<'integrations'>,
    providerId,
    label: id,
    config: {},
    state,
    hasSecret: true,
    lastCheckedAt: null,
    lastErrorCode: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('automation connection filters', () => {
  it('accepts only OpenAI and Anthropic provider ids as AI', () => {
    expect(isAiProviderId('openai')).toBe(true);
    expect(isAiProviderId('anthropic')).toBe(true);
    expect(isAiProviderId('mcp_github')).toBe(false);
    expect(isAiProviderId('jira')).toBe(false);
  });

  it('recognizes MCP connections by their provider prefix', () => {
    expect(isMcpProviderId('mcp_github')).toBe(true);
    expect(isMcpProviderId('openai')).toBe(false);
    expect(isMcpProviderId('jira')).toBe(false);
  });

  it('requires a connected AI provider and keeps disconnected MCP rows visible', () => {
    const connections = [
      connection('openai_ready', 'openai'),
      connection('anthropic_unverified', 'anthropic', 'unverified'),
      connection('mcp_docs', 'mcp_docs'),
      connection('mcp_broken', 'mcp_broken', 'error'),
      connection('jira', 'jira'),
    ];

    expect(connectedAiConnections(connections).map(({ _id }) => _id)).toEqual(['openai_ready']);
    expect(mcpConnections(connections).map(({ _id }) => _id)).toEqual(['mcp_docs', 'mcp_broken']);
  });

  it('does not treat a disconnected saved selection as usable', () => {
    const connections = [
      connection('openai_ready', 'openai'),
      connection('openai_broken', 'openai', 'error'),
    ];

    expect(selectedAiConnection(connections, 'openai_ready')).toMatchObject({
      _id: 'openai_ready',
    });
    expect(selectedAiConnection(connections, 'openai_broken')).toBeNull();
    expect(selectedAiConnection(connections, 'mcp_docs')).toBeNull();
    expect(selectedAiConnection(connections, null)).toBeNull();
  });
});

describe('automation draft readiness', () => {
  const model = connection('openai_ready', 'openai');
  const tool = connection('mcp_docs', 'mcp_docs');
  const base = [model, tool];

  it('requires a prompt, a connected AI provider, and connected MCP selections', () => {
    expect(automationDraftReady('Summarize the session.', model._id, [], base)).toBe(true);
    expect(automationDraftReady('Summarize the session.', model._id, [tool._id], base)).toBe(true);
    expect(automationDraftReady('', model._id, [], base)).toBe(false);
    expect(
      automationDraftReady(
        'Summarize the session.',
        connection('openai_broken', 'openai', 'error')._id,
        [],
        [connection('openai_broken', 'openai', 'error')],
      ),
    ).toBe(false);
  });

  it('rejects unavailable, duplicate, or over-limit tool selections', () => {
    expect(
      automationDraftReady(
        'Summarize the session.',
        model._id,
        [connection('mcp_broken', 'mcp_broken', 'error')._id],
        [model, connection('mcp_broken', 'mcp_broken', 'error')],
      ),
    ).toBe(false);
    expect(
      automationDraftReady('Summarize the session.', model._id, [tool._id, tool._id], base),
    ).toBe(false);
    const many = Array.from({ length: 6 }, (_, index) =>
      connection(`mcp_${index}`, `mcp_${index}`),
    );
    expect(
      automationDraftReady(
        'Summarize the session.',
        model._id,
        many.map(({ _id }) => _id),
        [model, ...many],
      ),
    ).toBe(false);
    expect(automationDraftReady('Summarize the session.', model._id, [model._id], base)).toBe(
      false,
    );
  });
});

describe('automation run presentation', () => {
  it('covers every run status without approval language', () => {
    const statuses: SessionAutomationRunStatus[] = [
      'queued',
      'running',
      'completed',
      'failed',
      'uncertain',
      'stopped',
    ];

    for (const status of statuses) {
      expect(RUN_STATUS[status].label).not.toMatch(/approval/i);
    }
    expect(RUN_STATUS.uncertain).toEqual({ label: 'Needs review', tone: 'warning' });
  });
});

describe('automation selection helpers', () => {
  it('compares selected ids without depending on order', () => {
    expect(sameIdSet(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameIdSet(['a'], ['a', 'b'])).toBe(false);
    expect(sameIdSet([], [])).toBe(true);
  });

  it('labels the optional tool selection compactly', () => {
    expect(toolSelectionLabel(0)).toBe('No MCP connections allowed');
    expect(toolSelectionLabel(1)).toBe('1 MCP connection allowed');
    expect(toolSelectionLabel(2)).toBe('2 MCP connections allowed');
  });
});
