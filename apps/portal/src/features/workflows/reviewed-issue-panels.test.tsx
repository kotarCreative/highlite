import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { Id } from '@/features/backend/api';
import { REVIEWED_ISSUE_FLOW_STEPS } from './reviewed-issue-model';
import type { ReviewedIssuePreview } from './types';
import { ReviewedIssueApproval, ReviewedIssueFlowchart } from './workflows-page';

const preview: ReviewedIssuePreview = {
  connectionId: 'mcp_issues' as Id<'integrations'>,
  destination: 'https://issues.example.test/project',
  toolName: 'create_issue',
  version: 1,
  connectionName: 'Issue tracker',
  approvalToken: 'opaque-token',
};

describe('reviewed issue panels', () => {
  it('renders the flow as a labelled ordered figure with every fixed step', () => {
    const html = renderToStaticMarkup(<ReviewedIssueFlowchart />);

    expect(html).toContain('<figure');
    expect(html).toContain('aria-labelledby="automation-reviewed-flow-heading"');
    expect(html).toContain('aria-describedby="automation-reviewed-flow-summary"');
    expect(html).toContain('<ol');
    for (const step of REVIEWED_ISSUE_FLOW_STEPS) {
      expect(html).toContain(step.title);
    }
    expect(html).toContain('No model is called');
  });

  it('renders the exact revision-bound preview and approval control', () => {
    const html = renderToStaticMarkup(
      <ReviewedIssueApproval
        preview={preview}
        revision={4}
        confirmed={false}
        disabled={false}
        onConfirm={() => undefined}
      />,
    );

    expect(html).toContain('Exact action preview');
    expect(html).toContain('Revision 4');
    expect(html).toContain('Issue tracker');
    expect(html).toContain('https://issues.example.test/project');
    expect(html).toContain('create_issue');
    expect(html).toContain('for revision 4');
    expect(html).toContain('type="checkbox"');
  });
});
