import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { IntegrationConnection, IntegrationProvider } from '@/features/integrations/types';
import { WorkflowSetupPanel } from './workflow-setup';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) =>
    createElement('a', { href: to }, children),
}));

const now = Date.UTC(2026, 11, 7, 16, 30);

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

const providers = [
  provider('openai', 'OpenAI'),
  provider('anthropic', 'Anthropic'),
  provider('mcp_custom', 'MCP server'),
];

function connection(
  id: string,
  providerId: string,
  label: string,
  state: IntegrationConnection['state'] = 'connected',
  config: Record<string, string> = {},
): IntegrationConnection {
  return {
    _id: id as Id<'integrations'>,
    providerId,
    label,
    config,
    state,
    hasSecret: true,
    lastCheckedAt: now,
    lastErrorCode: null,
    createdAt: now,
    updatedAt: now,
  };
}

const connections = [
  connection('model-one', 'openai', 'Research model', 'connected', {
    defaultModel: 'workspace/custom-model-v1',
  }),
  connection('model-two', 'anthropic', 'Review model'),
  connection('tool-one', 'mcp_custom', 'Issue tracker'),
  connection('tool-two', 'mcp_custom', 'Old archive', 'error'),
];

function render(overrides: {
  connections?: readonly IntegrationConnection[];
  modelId?: Id<'integrations'> | null;
  judgeModelId?: Id<'integrations'> | null;
}): string {
  return renderToStaticMarkup(
    createElement(WorkflowSetupPanel, {
      open: true,
      onOpenChange: () => undefined,
      prompt: 'Create one issue when the recording shows the bug.',
      onPromptChange: () => undefined,
      modelId: overrides.modelId === undefined ? connections[0]._id : overrides.modelId,
      onModelChange: () => undefined,
      judgeModelId:
        overrides.judgeModelId === undefined ? connections[1]._id : overrides.judgeModelId,
      onJudgeChange: () => undefined,
      connections: overrides.connections ?? connections,
      providers,
      connectionIds: [connections[2]._id],
      onConnectionIdsChange: () => undefined,
      disabled: false,
      summary: 'Prompt set · Research model · Runtime judgment on · 1 MCP connection',
    }),
  );
}

describe('workflow setup presentation', () => {
  it('starts with the prompt and leaves the trigger to the canvas', () => {
    const markup = render({});

    expect(markup.indexOf('id="automation-prompt"')).toBeLessThan(markup.indexOf('Generate with'));
    expect(markup.indexOf('Generate with')).toBeLessThan(markup.indexOf('MCP connections'));
    expect(markup).not.toContain('Fixed trigger');
    expect(markup).not.toContain('Trigger:');
    expect(markup).not.toContain('Session processed');
  });

  it('shows admin labels verbatim in compact select and MCP rows', () => {
    const markup = render({});

    expect(markup).toContain('>Research model</option>');
    expect(markup).toContain('>Review model</option>');
    expect(markup).toContain('>Issue tracker</span>');
    expect(markup).toContain('>Old archive</span>');
    expect(markup).not.toContain('workspace/custom-model-v1');
    expect(markup).not.toContain('>Connected<');
    expect(markup).not.toContain('Reconnect first');
    expect(markup).toContain('Reconnect to use');
    expect(markup).toContain('1 of 5 selected.');
  });

  it('offers runtime judgment as an explicit off choice', () => {
    const markup = render({});

    expect(markup).toContain('<option value="">Off</option>');
    expect(markup).toContain('Runtime model');
    expect(markup).not.toContain('one tool-free');
  });

  it('disambiguates identical labels without changing them', () => {
    const markup = render({
      connections: [
        connection('model-one', 'openai', 'Reviewer'),
        connection('model-two', 'anthropic', 'Reviewer'),
      ],
      modelId: null,
    });

    expect(markup).toContain('>Reviewer (OpenAI)</option>');
    expect(markup).toContain('>Reviewer (Anthropic)</option>');
  });

  it('replaces the model pickers with a connect action when none are available', () => {
    const markup = render({
      connections: [connection('tool-one', 'mcp_custom', 'Issue tracker')],
      modelId: null,
      judgeModelId: null,
    });

    expect(markup).toContain('No connected model.');
    expect(markup).toContain('Connect a provider');
    expect(markup).not.toContain('workflow-runtime-model');
  });

  it('keeps a disconnected saved model visible and explainable', () => {
    const markup = render({
      connections: [connection('model-one', 'openai', 'Saved reviewer', 'error')],
      modelId: 'model-one' as Id<'integrations'>,
      judgeModelId: null,
    });

    expect(markup).toContain('Saved reviewer — reconnect required');
  });
});
