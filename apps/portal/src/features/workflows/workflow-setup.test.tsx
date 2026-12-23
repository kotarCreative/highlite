import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { IntegrationConnection, IntegrationProvider } from '@/features/integrations/types';
import { ModelsAndToolsFields } from './workflow-setup';

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) =>
    createElement('a', { href: to }, children),
}));

const now = Date.UTC(2026, 11, 7, 16, 30);

function provider(
  id: string,
  name: string,
  models: Array<{ value: string; label: string }> = [],
): IntegrationProvider {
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
    configFields:
      models.length > 0
        ? [
            {
              key: 'defaultModel',
              label: 'Default model',
              kind: 'text',
              required: false,
              placeholder: null,
              help: null,
              defaultValue: null,
              options: models,
            },
          ]
        : [],
  };
}

const providers = [
  provider('openai', 'OpenAI', [
    { value: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
    { value: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
  ]),
  provider('anthropic', 'Anthropic', [{ value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' }]),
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
  model?: string | null;
  judgeModelId?: Id<'integrations'> | null;
  judgeModel?: string | null;
  connectionIds?: readonly Id<'integrations'>[];
}): string {
  return renderToStaticMarkup(
    createElement(ModelsAndToolsFields, {
      modelId: overrides.modelId === undefined ? connections[0]._id : overrides.modelId,
      model: overrides.model === undefined ? 'workspace/custom-model-v1' : overrides.model,
      onModelChange: () => undefined,
      onModelSelect: () => undefined,
      judgeModelId:
        overrides.judgeModelId === undefined ? connections[1]._id : overrides.judgeModelId,
      judgeModel: overrides.judgeModel === undefined ? 'claude-sonnet-4-6' : overrides.judgeModel,
      onJudgeChange: () => undefined,
      onJudgeModelSelect: () => undefined,
      connections: overrides.connections ?? connections,
      providers,
      connectionIds: overrides.connectionIds ?? [connections[2]._id],
      onConnectionIdsChange: () => undefined,
      disabled: false,
    }),
  );
}

describe('models and tools presentation', () => {
  it('presents generation before MCP connections and leaves the trigger to the canvas', () => {
    const markup = render({});

    expect(markup.indexOf('Generation')).toBeLessThan(markup.indexOf('MCP connections'));
    expect(markup).not.toContain('Fixed trigger');
    expect(markup).not.toContain('Trigger:');
    expect(markup).not.toContain('Session processed');
  });

  it('shows admin labels verbatim in provider selects and model options', () => {
    const markup = render({});

    expect(markup).toContain('>Research model</option>');
    expect(markup).toContain('>Review model</option>');
    expect(markup).toContain('>GPT-6.2 Sol</option>');
    expect(markup).toContain('>GPT-4.1 mini</option>');
    expect(markup).toContain('>Claude Sonnet 4.6</option>');
    expect(markup).toContain('>workspace/custom-model-v1</option>');
    expect(markup).toContain('>Issue tracker</span>');
    expect(markup).toContain('>Old archive</span>');
    expect(markup).not.toContain('>Connected<');
    expect(markup).not.toContain('Reconnect first');
    expect(markup).toContain('Reconnect to use');
    expect(markup).toContain('Only tools allowed by each connection’s permission are offered.');
    expect(markup).toContain('1 of 5 selected.');
  });

  it('offers labeled provider and model pickers for generation and optional runtime', () => {
    const markup = render({});

    expect(markup).toContain('workflow-authoring-provider');
    expect(markup).toContain('workflow-authoring-model');
    expect(markup).toContain('workflow-runtime-provider');
    expect(markup).toContain('workflow-runtime-model');
    expect(markup).toContain('>Provider</label>');
    expect(markup).toContain('>Model</label>');
    expect(markup).toContain('>Runtime provider</label>');
    expect(markup).toContain('>Runtime model</label>');
    expect(markup.match(/>Provider<\/label>/g)).toHaveLength(1);
    expect(markup.match(/>Model<\/label>/g)).toHaveLength(1);
    expect(markup).toContain('<option value="">Off</option>');
    expect(markup).toContain('Runtime analysis');
    expect(markup).not.toContain('one tool-free');

    for (const field of [
      'workflow-authoring-provider',
      'workflow-authoring-model',
      'workflow-runtime-provider',
      'workflow-runtime-model',
    ]) {
      const label = markup.match(new RegExp(`for="([^"]*${field}[^"]*)"`));
      expect(label).not.toBeNull();
      expect(markup).toContain(`id="${label![1]}"`);
    }
  });

  it('keeps runtime analysis collapsed until enabled, then keeps configured choices open', () => {
    const off = render({ judgeModelId: null, judgeModel: null });
    expect(off).toContain('Runtime analysis');
    expect(off).toContain('>Off<');
    expect(off).not.toContain('>On<');
    expect(off).toContain('hidden=""');

    const on = render({});
    expect(on).toContain('>On<');
    expect(on).not.toContain('hidden=""');
  });

  it('disables unselected MCP connections when the limit is reached', () => {
    const markup = render({
      connectionIds: ['a', 'b', 'c', 'd', 'e'] as Id<'integrations'>[],
    });

    expect(markup).toContain('5 of 5 selected.');
    expect(markup).toContain('Remove one to choose another.');
    expect(markup.match(/disabled=""/g)).toHaveLength(2);
  });

  it('disambiguates identical labels without changing them', () => {
    const markup = render({
      connections: [
        connection('model-one', 'openai', 'Reviewer'),
        connection('model-two', 'anthropic', 'Reviewer'),
      ],
      modelId: null,
      model: null,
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
