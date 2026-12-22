import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { Id } from '@/features/backend/api';
import type { IntegrationConnection, IntegrationProvider } from '@/features/integrations/types';
import { WorkflowDesignerSettings, WorkflowSetupPanel } from './workflow-setup';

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
}): string {
  return renderToStaticMarkup(
    createElement(WorkflowSetupPanel, {
      open: true,
      onOpenChange: () => undefined,
      prompt: 'Create one issue when the recording shows the bug.',
      onPromptChange: () => undefined,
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
    expect(markup).toContain('1 of 5 selected.');
  });

  it('offers provider and model pickers for generation and optional runtime', () => {
    const markup = render({});

    expect(markup).toContain('workflow-authoring-provider');
    expect(markup).toContain('workflow-authoring-model');
    expect(markup).toContain('workflow-runtime-provider');
    expect(markup).toContain('workflow-runtime-model');
    expect(markup).toContain('>Provider</label>');
    expect(markup).toContain('>Model</label>');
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

describe('workflow designer settings', () => {
  function renderSettings(
    overrides: Partial<Parameters<typeof WorkflowDesignerSettings>[0]> = {},
  ): string {
    return renderToStaticMarkup(
      createElement(WorkflowDesignerSettings, {
        open: true,
        onOpenChange: () => undefined,
        disabled: false,
        showErrors: false,
        name: 'Checkout follow-up',
        onNameChange: () => undefined,
        nameError: null,
        embedId: 'site-one' as Id<'embeds'>,
        onEmbedIdChange: () => undefined,
        sites: [{ id: 'site-one' as Id<'embeds'>, name: 'Shop', origin: 'https://shop.test' }],
        siteError: null,
        siteMissing: false,
        toolsError: null,
        modelId: connections[0]._id,
        model: 'workspace/custom-model-v1',
        onModelChange: () => undefined,
        onModelSelect: () => undefined,
        judgeModelId: connections[1]._id,
        judgeModel: 'claude-sonnet-4-6',
        onJudgeChange: () => undefined,
        onJudgeModelSelect: () => undefined,
        connections,
        providers,
        connectionIds: [connections[2]._id],
        onConnectionIdsChange: () => undefined,
        summary: 'Checkout follow-up · Shop · 1 MCP connection',
        ...overrides,
      }),
    );
  }

  it('keeps settings accessible with labels, names, sites, and connection choices', () => {
    const markup = renderSettings({});

    expect(markup).toContain('aria-label="Workflow settings"');
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('Workflow settings');
    expect(markup).toContain('Checkout follow-up · Shop · 1 MCP connection');
    expect(markup).toContain('>Automation name</label>');
    expect(markup).toContain('value="Checkout follow-up"');
    expect(markup).toContain('>Assigned site</label>');
    expect(markup).toContain('>Shop — https://shop.test</option>');
    expect(markup).toContain('Only processed captures from the assigned site');
    expect(markup).toContain('>Provider</label>');
    expect(markup).toContain('>Model</label>');
    expect(markup).toContain('>Issue tracker</span>');
    expect(markup).toContain('1 of 5 selected.');
    expect(markup).not.toContain('Workflow prompt');
  });

  it('shows validation errors only when requested and flags removed sites', () => {
    const hidden = renderSettings({
      showErrors: false,
      name: '',
      nameError: 'Enter a name for this automation.',
      toolsError: 'Choose a generation model.',
    });
    expect(hidden).not.toContain('Enter a name for this automation.');
    expect(hidden).not.toContain('Choose a generation model.');

    const visible = renderSettings({
      showErrors: true,
      name: '',
      nameError: 'Enter a name for this automation.',
      embedId: 'removed-site' as Id<'embeds'>,
      siteError: 'Choose an available site.',
      siteMissing: true,
      toolsError: 'Choose a generation model.',
      sites: [],
    });
    expect(visible).toContain('Enter a name for this automation.');
    expect(visible).toContain('Choose a generation model.');
    expect(visible).toContain('Site removed — choose another');
    expect(visible).toContain('No sites are registered yet.');
    expect(visible).toContain('Register a site in Admin → Sites');
    expect(visible).toContain('aria-invalid="true"');
  });

  it('collapses the settings panel while keeping its summary visible', () => {
    const markup = renderSettings({ open: false });
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('hidden=""');
  });
});
