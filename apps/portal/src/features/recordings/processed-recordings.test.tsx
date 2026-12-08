import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import {
  ProcessedRecordingsList,
  ProcessedRecordingsSection,
  RecordingLabels,
} from '@/features/recordings/processed-recordings';
import type { ProcessedRecording } from '@/features/recordings/use-processed-recordings';

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    params,
    children,
    ...rest
  }: {
    to: string;
    params?: Record<string, string>;
    children: ReactNode;
    [key: string]: unknown;
  }) =>
    createElement(
      'a',
      {
        ...rest,
        href: Object.entries(params ?? {}).reduce(
          (path, [key, value]) => path.replace(`$${key}`, value),
          to,
        ),
      },
      children,
    ),
}));

const RECORDING: ProcessedRecording = {
  sessionId: `cap_${'a'.repeat(24)}`,
  createdAt: new Date(2026, 0, 15, 10, 30).getTime(),
  expiresAt: new Date(2026, 0, 22, 10, 30).getTime(),
  status: 'processed',
  metadata: {},
};

function render(state: Parameters<typeof ProcessedRecordingsSection>[0]['state']): string {
  return renderToStaticMarkup(
    createElement(ProcessedRecordingsSection, { state, onRetry: () => undefined }),
  );
}

function renderList(recordings: readonly ProcessedRecording[]): string {
  return renderToStaticMarkup(createElement(ProcessedRecordingsList, { recordings }));
}

describe('processed recordings section', () => {
  it('announces its loading state without tenant data', () => {
    const markup = render({ status: 'loading' });

    expect(markup).toContain('Processed recordings');
    expect(markup).not.toContain('Open a recording to review its selected frames and narration');
    expect(markup).toContain('Checking processed recordings');
    expect(markup).toContain('role="status"');
  });

  it('shows an empty state that does not claim a recording was processed', () => {
    const markup = render({ status: 'ready', recordings: [] });

    expect(markup).toContain('No processed recordings yet');
    expect(markup).toContain('workspace processor');
    expect(markup).not.toContain('Compiled');
  });

  it('offers only a read retry, never a processing retry', () => {
    const markup = render({ status: 'unavailable' });

    expect(markup).toContain('Couldn’t load processed recordings');
    expect(markup).toContain('doesn’t re-run processing');
    expect(markup).toContain('Try again');
    expect(markup).not.toContain('Reprocess');
    expect(markup).not.toContain('Retry processing');
  });

  it('links a processed recording to its artifact detail', () => {
    const markup = renderList([RECORDING]);

    expect(markup).toContain('Processed');
    expect(markup).toContain(RECORDING.sessionId);
    expect(markup).toContain(`href="/sessions/recordings/${RECORDING.sessionId}"`);
    expect(markup).not.toContain('download=');
  });

  it('renders one list item per recording, including failures', () => {
    const markup = renderList([
      RECORDING,
      { ...RECORDING, sessionId: `cap_${'b'.repeat(24)}`, status: 'failed' },
    ]);

    expect(markup).toContain('<ul role="list"');
    expect(markup.match(/<li\b/g)).toHaveLength(2);
  });

  it('lists a visible failure state without a link or retry', () => {
    const markup = renderList([{ ...RECORDING, status: 'failed' }]);

    expect(markup).toContain('Processing failed');
    expect(markup).toContain('couldn’t be processed');
    expect(markup).toContain('Processing isn’t retried from the portal');
    expect(markup).not.toContain('<a ');
    expect(markup).not.toContain('href=');
    expect(markup).not.toContain('download=');
  });

  it('escapes session ids and host labels as plain text', () => {
    const markup = renderList([
      {
        ...RECORDING,
        sessionId: '<script>alert(1)</script>',
        status: 'failed',
        metadata: {
          user: '<img src=x onerror=alert(1)>',
          env: 'prod & "safe"',
        },
      },
    ]);

    expect(markup).toContain('&lt;script&gt;');
    expect(markup).toContain('&lt;img');
    expect(markup).not.toContain('<script>');
    expect(markup).not.toContain('<img');
    expect(markup).toContain('prod &amp; &quot;safe&quot;');
  });

  it('renders sorted metadata labels and omits an empty map', () => {
    expect(
      renderToStaticMarkup(createElement(RecordingLabels, { metadata: { beta: '2', alpha: '1' } })),
    ).toContain('alpha');
    expect(renderToStaticMarkup(createElement(RecordingLabels, { metadata: {} }))).toBe('');
  });
});
