import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { IntegrationConnection, IntegrationProvider } from '@/features/integrations/types';
import {
  aiConnectionChoices,
  automationDraftReady,
  connectedAiConnections,
  connectionChoiceText,
  connectionChoices,
  isAiProviderId,
  isMcpProviderId,
  mcpConnectionChoices,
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

function provider(id: string, name: string): IntegrationProvider {
  return {
    id,
    name,
    category: 'ai',
    description: '',
    docsUrl: '',
    authKind: 'api-key',
    allowCustomLabel: true,
    connectable: true,
    allowMultiple: true,
    capabilities: ['text.generate'],
    secretFields: [],
    configFields: [],
  };
}

function labeled(
  id: string,
  providerId: string,
  label: string,
  config: Record<string, string> = {},
  state: IntegrationConnection['state'] = 'connected',
): IntegrationConnection {
  return { ...connection(id, providerId, state), label, config };
}

describe('connection label choices', () => {
  const providers = [provider('openai', 'OpenAI'), provider('anthropic', 'Anthropic')];

  it('keeps admin labels verbatim instead of substituting provider or model names', () => {
    const choices = aiConnectionChoices(
      [
        labeled('one', 'openai', 'Tax reviewer', { defaultModel: 'gpt-4.1-mini' }),
        labeled('two', 'anthropic', 'Scene summarizer', { defaultModel: 'workspace/custom-v1' }),
      ],
      providers,
    );

    expect(choices.map(({ label }) => label)).toEqual(['Tax reviewer', 'Scene summarizer']);
    expect(choices.map(connectionChoiceText)).toEqual(['Tax reviewer', 'Scene summarizer']);
  });

  it('adds provider detail only when visible labels collide', () => {
    const choices = connectionChoices(
      [
        labeled('one', 'openai', 'Reviewer'),
        labeled('two', 'anthropic', 'Reviewer'),
        labeled('three', 'openai', 'Solo'),
      ],
      providers,
    );

    expect(choices[0]).toMatchObject({ label: 'Reviewer', detail: 'OpenAI' });
    expect(choices[1]).toMatchObject({ label: 'Reviewer', detail: 'Anthropic' });
    expect(choices[2]).toMatchObject({ label: 'Solo', detail: null });
    expect(choices.map(connectionChoiceText)).toEqual([
      'Reviewer (OpenAI)',
      'Reviewer (Anthropic)',
      'Solo',
    ]);
  });

  it('falls back to the configured custom model id to separate same-provider labels', () => {
    const choices = connectionChoices(
      [
        labeled('one', 'openai', 'Tuned model', { defaultModel: 'workspace/custom-a' }),
        labeled('two', 'openai', 'Tuned model', { defaultModel: 'workspace/custom-b' }),
      ],
      providers,
    );

    expect(choices.map(connectionChoiceText)).toEqual([
      'Tuned model (OpenAI · workspace/custom-a)',
      'Tuned model (OpenAI · workspace/custom-b)',
    ]);
  });

  it('offers only connected AI connections, including a custom configured model', () => {
    const connections = [
      labeled('ready', 'anthropic', 'Custom model', { defaultModel: 'vendor/custom-id' }),
      labeled('broken', 'openai', 'Needs setup', {}, 'error'),
      labeled('tool', 'mcp_custom', 'Search'),
    ];

    expect(aiConnectionChoices(connections, providers).map(({ label }) => label)).toEqual([
      'Custom model',
    ]);
  });

  it('keeps disconnected MCP rows visible and returns nothing when no models exist', () => {
    const connections = [
      labeled('tool', 'mcp_custom', 'Tracker'),
      labeled('offline', 'mcp_custom', 'Archive', {}, 'error'),
    ];

    expect(mcpConnectionChoices(connections, providers).map(({ label }) => label)).toEqual([
      'Tracker',
      'Archive',
    ]);
    expect(aiConnectionChoices(connections, providers)).toEqual([]);
  });
});
