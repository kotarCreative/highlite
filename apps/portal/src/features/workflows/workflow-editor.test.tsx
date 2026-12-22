import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { Id } from '@/features/backend/api';
import type {
  IntegrationConnection,
  IntegrationProvider,
  IntegrationsOverview,
} from '@/features/integrations/types';
import { buildWorkflowPlan } from '../../../convex/automations/workflowPlan';
import { AutomationEditor } from './workflow-editor';
import type { AutomationEditorInitial } from './workflow-editor';

vi.mock('convex/react', () => ({
  useAction: () => () => Promise.resolve(undefined),
  useMutation: () => () => Promise.resolve(undefined),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: () => null,
  useNavigate: () => () => undefined,
}));

const now = Date.UTC(2026, 11, 7, 16, 30);

const providers: IntegrationProvider[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    category: 'ai',
    description: '',
    docsUrl: '',
    authKind: 'api-key',
    allowCustomLabel: true,
    connectable: true,
    allowMultiple: true,
    capabilities: ['text.generate'],
    secretFields: [],
    configFields: [
      {
        key: 'defaultModel',
        label: 'Default model',
        kind: 'text',
        required: false,
        placeholder: null,
        help: null,
        defaultValue: null,
        options: [{ value: 'gpt-model', label: 'GPT model' }],
      },
    ],
  },
  {
    id: 'mcp_custom',
    name: 'MCP server',
    category: 'tools',
    description: '',
    docsUrl: '',
    authKind: 'token',
    allowCustomLabel: true,
    connectable: true,
    allowMultiple: true,
    capabilities: ['tools.mcp'],
    secretFields: [],
    configFields: [],
  },
];

const modelConnection: IntegrationConnection = {
  _id: 'model-one' as Id<'integrations'>,
  providerId: 'openai',
  label: 'Research model',
  config: { defaultModel: 'gpt-model' },
  state: 'connected',
  hasSecret: true,
  lastCheckedAt: now,
  lastErrorCode: null,
  createdAt: now,
  updatedAt: now,
};

const toolConnection: IntegrationConnection = {
  _id: 'tool-one' as Id<'integrations'>,
  providerId: 'mcp_custom',
  label: 'Issue tracker',
  config: {},
  state: 'connected',
  hasSecret: true,
  lastCheckedAt: now,
  lastErrorCode: null,
  createdAt: now,
  updatedAt: now,
};

const integrations: IntegrationsOverview = {
  connections: [modelConnection, toolConnection],
  providers,
  secretStorageConfigured: true,
};

const sites = [{ id: 'site-one' as Id<'embeds'>, name: 'Shop', origin: 'https://shop.test' }];

const planOutput = buildWorkflowPlan({
  instruction: 'Continue only for a reproducible problem.',
  modelConnectionId: modelConnection._id,
  read: {
    connectionId: toolConnection._id,
    toolName: 'search_records',
    arguments: [{ name: 'query', source: { kind: 'input' } }],
  },
  write: {
    connectionId: toolConnection._id,
    toolName: 'create_record',
    arguments: [{ name: 'title', source: { kind: 'input' } }],
  },
});
if (!planOutput.ok) throw new Error(planOutput.message);
const plan = planOutput.value;

const savedInitial: AutomationEditorInitial = {
  id: 'automation-one' as Id<'sessionAutomations'>,
  name: 'Checkout follow-up',
  status: 'draft',
  activeRevision: null,
  rateLimited: false,
  draft: {
    revision: 1,
    prompt: 'Create one issue when the checkout bug repeats.',
    modelId: modelConnection._id,
    model: 'gpt-model',
    judgeModelId: modelConnection._id,
    judgeModel: 'gpt-model',
    toolIds: [toolConnection._id],
    embedId: sites[0].id,
    plan,
  },
};

function render(initial: AutomationEditorInitial | null = null): string {
  return renderToStaticMarkup(
    createElement(AutomationEditor, {
      expectedOrgId: 'org-one',
      integrations,
      sites,
      initial,
    }),
  );
}

describe('conversational automation editor', () => {
  it('replaces wizard steps with accessible settings, chat, and live preview', () => {
    const markup = render(null);

    expect(markup).toContain('Conversational designer');
    expect(markup).toContain('Design the workflow');
    expect(markup).toContain('aria-label="Workflow settings"');
    expect(markup).toContain(
      'Untitled automation · All sites · No model selected · 0 MCP connections',
    );
    expect(markup).toContain('Designer chat');
    expect(markup).toContain('Describe the workflow you want.');
    expect(markup).toContain('Describe the workflow</label>');
    expect(markup).toContain('0 / 4000');
    expect(markup).toContain('Design plan</button>');
    expect(markup).toContain('Live preview');
    expect(markup).toContain('Workflow preview');
    expect(markup).toContain('Save &amp; enable');
    expect(markup).toContain(
      'grid items-start gap-4 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]',
    );
    expect(markup).not.toContain('Step 1 of 3');
    expect(markup).not.toContain('Patch saved plan');
  });

  it('loads a saved automation with chat context, version history, patch flow, and save controls', () => {
    const markup = render(savedInitial);

    expect(markup).toContain('Create one issue when the checkout bug repeats.');
    expect(markup).toContain('Saved plan from revision 1 loaded.');
    expect(markup).toContain('Version 1 of 1');
    expect(markup).toContain('aria-label="Undo plan edit"');
    expect(markup).toContain('aria-label="Redo plan edit"');
    expect(markup).toContain('Choose plan version');
    expect(markup).toContain('Version 1 — Saved plan');
    expect(markup).toContain('Patch saved plan');
    expect(markup).toContain('Saved revision 1');
    expect(markup).toContain('>Patch plan</label>');
    expect(markup).toContain('Preview patch</button>');
    expect(markup).toContain('Checkout follow-up');
    expect(markup).toContain('Revision 1 is saved.');
    expect(markup).toContain('Save &amp; enable');
    expect(markup).toContain('Research model');
    expect(markup).toContain('Issue tracker');
    // The live preview uses the generated flow steps with resolved connection labels.
    expect(markup).toContain('Issue tracker. query ← recording text');
    expect(markup).not.toContain('tool-one. query ← recording text');
  });

  it('keeps settings validation visible for a removed saved site and blocks saving', () => {
    const markup = render({
      ...savedInitial,
      draft: { ...savedInitial.draft, embedId: 'removed-site' as Id<'embeds'> },
    });

    expect(markup).toContain('Site removed — choose another');
    expect(markup).toContain('aria-invalid="true"');
    expect(markup).toContain('Save &amp; enable');
    // The save button is disabled while the site target is invalid.
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>.*?Save &amp; enable/s);
  });
});
