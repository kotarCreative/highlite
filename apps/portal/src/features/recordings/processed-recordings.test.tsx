import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { RecordingLabels } from '@/features/recordings/processed-recordings';
import type {
  ProcessedRecording,
  ProcessedRecordingsState,
} from '@/features/recordings/use-processed-recordings';
import type { SessionList as SessionListDto } from '@/features/sessions/session-contract';
import { UnifiedSessionsList } from '@/features/sessions/session-list';
import type { QueuedRecordingsState } from '@/features/sessions/queued-recordings';
import type { SessionsResource } from '@/features/sessions/use-sessions';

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

const EMPTY_SESSIONS: SessionsResource<SessionListDto> = {
  status: 'ready',
  data: { sessions: [], truncated: false },
  retry: () => undefined,
};

const EMPTY_QUEUED: QueuedRecordingsState = {
  status: 'ready',
  recordings: [],
};

const RECORDING: ProcessedRecording = {
  sessionId: `cap_${'a'.repeat(24)}`,
  createdAt: new Date(2026, 0, 15, 10, 30).getTime(),
  expiresAt: new Date(2026, 0, 22, 10, 30).getTime(),
  status: 'processed',
  metadata: {},
};

function render(state: ProcessedRecordingsState): string {
  return renderToStaticMarkup(
    createElement(UnifiedSessionsList, {
      sessions: EMPTY_SESSIONS,
      processedRecordings: state,
      queuedRecordings: EMPTY_QUEUED,
      onRetryProcessedRecordings: () => undefined,
      onRetryQueuedRecordings: () => undefined,
    }),
  );
}

function renderList(recordings: readonly ProcessedRecording[]): string {
  return render({ status: 'ready', recordings });
}

describe('processed recordings in the unified sessions list', () => {
  it('announces its loading state without tenant data', () => {
    const markup = render({ status: 'loading' });

    expect(markup).toContain('Loading sessions');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain(RECORDING.sessionId);
  });

  it('shows an empty state that does not claim a recording was processed', () => {
    const markup = renderList([]);

    expect(markup).toContain('No sessions yet');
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

  it('links a processed recording to its artifact detail with an icon-only state indicator', () => {
    const markup = renderList([RECORDING]);

    expect(markup).toContain('aria-label="Processed"');
    expect(markup).toContain('title="Processed"');
    expect(markup).toContain('sr-only">Processed</span>');
    expect(markup).not.toContain('data-slot="badge"');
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
    expect(markup).toContain('title="Processed"');
    expect(markup).toContain('title="Processing failed"');
  });

  it('lists a visible failure state without a link, status badge, or retry', () => {
    const markup = renderList([{ ...RECORDING, status: 'failed' }]);

    expect(markup).toContain('aria-label="Processing failed"');
    expect(markup).toContain('title="Processing failed"');
    expect(markup).toContain('sr-only">Processing failed</span>');
    expect(markup).not.toContain('data-slot="badge"');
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
