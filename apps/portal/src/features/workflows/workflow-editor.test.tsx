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
import { AutomationEditor, shouldShowHistoryControls } from './workflow-editor';
import { SavedPlanPatchPanel } from './workflow-editor-steps';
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

function render(
  initial: AutomationEditorInitial | null = null,
  integrationsOverride: IntegrationsOverview = integrations,
): string {
  return renderToStaticMarkup(
    createElement(AutomationEditor, {
      expectedOrgId: 'org-one',
      integrations: integrationsOverride,
      sites,
      initial,
    }),
  );
}

describe('conversational automation editor', () => {
  it('starts a new automation on a focused name/site/prompt step with compact navigation', () => {
    const markup = render(null);

    expect(markup).toContain('aria-label="Automation steps"');
    expect(markup).toContain('Step 1 of 3');
    expect(markup).toContain('Name &amp; prompt');
    expect(markup).toContain('Models &amp; tools');
    expect(markup).toContain('Generate, review &amp; save');
    expect(markup).toContain('Name the automation, set its prompt, and choose its site.');
    expect(markup).not.toContain('Pick models, runtime analysis, and MCP connections.');
    expect(markup).not.toContain('Generate, review, and save to enable this revision.');
    expect(markup).toContain('aria-current="step"');
    expect(markup).not.toContain('Conversational designer');
    expect(markup).not.toContain('Design the workflow');
    expect(markup).not.toContain('Untitled automation · All sites');
    expect(markup).toContain('>Automation name</label>');
    expect(markup).toContain('>Workflow prompt</label>');
    expect(markup).toContain('0 / 4000');
    expect(markup).toContain('>Assigned site</label>');
    expect(markup).toContain('>All sites</option>');
    expect(markup).toContain('Continue <svg');
    expect(markup).not.toContain('Back</button>');
    expect(markup).not.toContain('wizard-authoring-provider-');
    expect(markup).not.toContain('Designer chat');
    expect(markup).not.toContain('Live preview');
    expect(markup).not.toContain('Save &amp; enable');
    expect(markup).not.toContain('Patch saved plan');
    expect(markup).toContain('grid items-start gap-4 lg:grid-cols-[210px_minmax(0,1fr)] lg:gap-6');
  });

  it('opens a valid saved automation on a single wide review preview with compact save, chat, and patch controls', () => {
    const markup = render(savedInitial);

    expect(markup).toContain('Step 3 of 3');
    expect(markup).toContain('Generate, review &amp; save');
    expect(markup).toContain('Generate, review, and save to enable this revision.');
    expect(markup).not.toContain('Name the automation, set its prompt, and choose its site.');
    expect(markup).not.toContain('Conversational designer');
    expect(markup).not.toContain('Design the workflow');
    expect(markup).not.toContain('Checkout follow-up · Shop · gpt-model');
    expect(markup).toContain('aria-label="Save and enable"');
    expect(markup).toContain('Revision 1 is saved.');
    expect(markup).toContain('Save &amp; enable');
    expect(markup).not.toContain('server approval token');
    expect(markup).not.toContain('Saving creates or updates this revision');
    expect(markup).toContain('Back</button>');
    expect(markup).not.toContain('Continue <svg');

    expect(markup).toContain('Live preview');
    expect(markup).toContain('Plan ready');
    expect(markup).not.toContain('Read-only preview. Select a step');
    expect(markup).toContain('Research model');
    expect(markup).toContain('Issue tracker');
    expect(markup).toContain('Issue tracker. query ← recording text');
    expect(markup).not.toContain('tool-one. query ← recording text');

    // Only one version exists and undo/redo are unavailable, so history controls stay hidden.
    expect(markup).not.toContain('Version 1 of 1');
    expect(markup).not.toContain('aria-label="Undo plan edit"');
    expect(markup).not.toContain('aria-label="Redo plan edit"');
    expect(markup).not.toContain('Choose plan version');

    // Chat is closed by default; the clear toggle opens it, and regeneration remains available.
    expect(markup).not.toContain('Designer chat');
    expect(markup).not.toContain('Request change</button>');
    expect(markup).toContain('Request a change');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('Regenerate full plan');
    expect(markup).not.toContain('>Generate plan</button>');

    // Patch is a compact disclosure row.
    expect(markup).toContain('Patch saved plan');
    expect(markup).toContain('Revision 1');
    expect(markup).not.toContain('Open patch request');
    expect(markup).not.toContain('>Patch plan</label>');
    expect(markup).not.toContain('Preview patch</button>');
  });

  it('starts a saved automation on the tools step when its connections need attention', () => {
    const toolConnectionDisconnected: IntegrationConnection = {
      ...toolConnection,
      state: 'error',
    };
    const markup = render(savedInitial, {
      ...integrations,
      connections: [modelConnection, toolConnectionDisconnected],
    });

    expect(markup).toContain('Step 2 of 3');
    expect(markup).toContain('Models &amp; tools');
    expect(markup).toContain('Pick models, runtime analysis, and MCP connections.');
    expect(markup).toContain('MCP connections');
    expect(markup).toContain('Reconnect to use');
    expect(markup).toContain('Back</button>');
    expect(markup).toContain('Continue <svg');
    expect(markup).not.toContain('Designer chat');
    expect(markup).not.toContain('Save &amp; enable');
  });

  it('keeps saved field input and removed-site validation visible without exposing review save controls', () => {
    const markup = render({
      ...savedInitial,
      draft: { ...savedInitial.draft, embedId: 'removed-site' as Id<'embeds'> },
    });

    expect(markup).toContain('Step 1 of 3');
    expect(markup).toContain('value="Checkout follow-up"');
    expect(markup).toContain('Create one issue when the checkout bug repeats.');
    expect(markup).toContain('Site removed — choose another');
    expect(markup).toContain('aria-invalid="true"');
    expect(markup).toContain('Choose an available site.');
    expect(markup).not.toContain('Save &amp; enable');
  });

  it('hides version history controls until another version or undo/redo exists', () => {
    expect(shouldShowHistoryControls({ versionCount: 0, canUndo: false, canRedo: false })).toBe(
      false,
    );
    expect(shouldShowHistoryControls({ versionCount: 1, canUndo: false, canRedo: false })).toBe(
      false,
    );
    expect(shouldShowHistoryControls({ versionCount: 2, canUndo: false, canRedo: true })).toBe(
      true,
    );
    expect(shouldShowHistoryControls({ versionCount: 1, canUndo: true, canRedo: false })).toBe(
      true,
    );
  });
});

describe('saved-plan patch disclosure', () => {
  const patchedSteps = {
    added: ['Read search_records (s2)'],
    updated: ['Write create_record (s4)'],
    removed: [],
  };

  it('keeps the patch editor collapsed until opted in while showing affected-step summaries', () => {
    const markup = renderToStaticMarkup(
      createElement(SavedPlanPatchPanel, {
        savedRevision: 2,
        open: false,
        onOpenChange: () => undefined,
        instruction: 'Use a shorter title.',
        onInstructionChange: () => undefined,
        canPatch: true,
        blockedReason: 'Choose a generation model and connected tools to patch this plan.',
        pending: false,
        patchedSteps,
        onPreviewPatch: () => undefined,
      }),
    );

    expect(markup).toContain('Patch saved plan');
    expect(markup).toContain('Revision 2');
    expect(markup).not.toContain('Open patch request');
    expect(markup).not.toContain('Optional. Ask for a focused change');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).not.toContain('>Patch plan</label>');
    expect(markup).not.toContain('Preview patch</button>');
    expect(markup).toContain('Unsaved patch');
    expect(markup).toMatch(/added<\/span>: Read search_records \(s2\)/);
    expect(markup).toMatch(/updated<\/span>: Write create_record \(s4\)/);
  });

  it('expands the patch request with its textarea, preview action, and patch summary', () => {
    const markup = renderToStaticMarkup(
      createElement(SavedPlanPatchPanel, {
        savedRevision: 2,
        open: true,
        onOpenChange: () => undefined,
        instruction: 'Use a shorter title.',
        onInstructionChange: () => undefined,
        canPatch: false,
        blockedReason: 'Restore the saved prompt to patch the current plan.',
        pending: false,
        patchedSteps,
        onPreviewPatch: () => undefined,
      }),
    );

    expect(markup).toContain('Patch saved plan');
    expect(markup).toContain('Revision 2');
    expect(markup).not.toContain('Hide patch request');
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('>Patch plan</label>');
    expect(markup).toContain('>Use a shorter title.</textarea>');
    expect(markup).toContain('Preview patch</button>');
    expect(markup).toContain('Previewing again replaces this unsaved patch.');
    expect(markup).toContain('Restore the saved prompt to patch the current plan.');
    expect(markup).toContain('Unsaved patch');
    expect(markup).toMatch(/added<\/span>: Read search_records \(s2\)/);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>.*?Preview patch/s);
  });
});
