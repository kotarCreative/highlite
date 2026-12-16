import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type {
  ProcessedRecording,
  ProcessedRecordingsState,
} from '@/features/recordings/use-processed-recordings';
import type {
  SessionList as SessionListDto,
  SessionRow,
} from '@/features/sessions/session-contract';
import { SessionsPageView } from '@/features/sessions/sessions-page';
import type { QueuedRecording, QueuedRecordingsState } from '@/features/sessions/queued-recordings';
import type { SessionsResource } from '@/features/sessions/use-sessions';

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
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

const READY: SessionsResource<SessionListDto> = {
  status: 'ready',
  data: { sessions: [], truncated: false },
  retry: () => undefined,
};

const EMPTY_PROCESSED: ProcessedRecordingsState = {
  status: 'ready',
  recordings: [],
};

const EMPTY_QUEUED: QueuedRecordingsState = {
  status: 'ready',
  recordings: [],
};

const BASE_TIME = new Date(2026, 0, 15, 10, 30).getTime();

const PROCESSED: ProcessedRecording = {
  sessionId: `cap_${'a'.repeat(24)}`,
  createdAt: BASE_TIME + 3_000,
  expiresAt: BASE_TIME + 7 * 24 * 60 * 60 * 1_000,
  status: 'processed',
  metadata: { env: 'prod' },
};

const FAILED: ProcessedRecording = {
  ...PROCESSED,
  sessionId: `cap_${'b'.repeat(24)}`,
  createdAt: BASE_TIME + 4_000,
  status: 'failed',
};

const QUEUED: QueuedRecording = {
  sessionId: 'queued_01',
  createdAt: BASE_TIME + 1_000,
  sizeBytes: 2_048,
  status: 'queued',
  metadata: {},
};

const COMPILED: SessionRow = {
  sessionId: 'relay_01',
  receivedAtMs: BASE_TIME + 2_000,
  durationMs: 12_000,
  bytes: 1_024,
  pageTitle: '<b>Relay session</b>',
  pageUrl: 'https://example.com/app',
  summary: 'Summary <script>alert(1)</script>',
  frameCount: 2,
};

function render({
  sessions,
  processedRecordings = EMPTY_PROCESSED,
  queuedRecordings = EMPTY_QUEUED,
}: {
  sessions: SessionsResource<SessionListDto>;
  processedRecordings?: ProcessedRecordingsState;
  queuedRecordings?: QueuedRecordingsState;
}): string {
  return renderToStaticMarkup(
    createElement(SessionsPageView, {
      sessions,
      processedRecordings,
      queuedRecordings,
      onRetryProcessedRecordings: () => undefined,
      onRetryQueuedRecordings: () => undefined,
    }),
  );
}

function rowMarkup(markup: string, sessionId: string): string {
  const index = markup.indexOf(sessionId);
  const start = markup.lastIndexOf('<li', index);
  const end = markup.indexOf('</li>', index);
  return markup.slice(start, end);
}

describe('unified sessions page', () => {
  it('omits compiled sessions and their error entirely when the deployment has no compiled reads', () => {
    const markup = render({
      sessions: { status: 'error', code: 'not_configured', retry: vi.fn() },
      processedRecordings: { status: 'ready', recordings: [PROCESSED] },
      queuedRecordings: { status: 'ready', recordings: [QUEUED] },
    });

    expect(markup).toContain('Sessions');
    expect(markup).toContain(PROCESSED.sessionId);
    expect(markup).toContain(QUEUED.sessionId);
    expect(markup).not.toContain('Couldn’t load sessions');
    expect(markup).not.toContain('title="Compiled session"');
    expect(markup).not.toContain('Try again');
  });

  it('keeps the compiled error and retry while still showing available rows', () => {
    const markup = render({
      sessions: { status: 'error', code: 'unavailable', retry: vi.fn() },
      processedRecordings: { status: 'ready', recordings: [PROCESSED] },
      queuedRecordings: { status: 'ready', recordings: [QUEUED] },
    });

    expect(markup).toContain('Couldn’t load sessions');
    expect(markup).toContain('The connection failed. Try again in a moment.');
    expect(markup).toContain('Try again');
    expect(markup).toContain(PROCESSED.sessionId);
    expect(markup).toContain(QUEUED.sessionId);
  });

  it('combines all sources newest-first in one list with icon-only state indicators', () => {
    const markup = render({
      sessions: {
        status: 'ready',
        data: { sessions: [COMPILED], truncated: false },
        retry: vi.fn(),
      },
      processedRecordings: { status: 'ready', recordings: [PROCESSED, FAILED] },
      queuedRecordings: { status: 'ready', recordings: [QUEUED] },
    });

    expect(markup.match(/<ul\b/g)).toHaveLength(1);
    expect(markup.match(/<li\b/g)).toHaveLength(4);

    expect(markup.indexOf(FAILED.sessionId)).toBeLessThan(markup.indexOf(PROCESSED.sessionId));
    expect(markup.indexOf(PROCESSED.sessionId)).toBeLessThan(markup.indexOf(COMPILED.sessionId));
    expect(markup.indexOf(COMPILED.sessionId)).toBeLessThan(markup.indexOf(QUEUED.sessionId));

    expect(markup).toContain('title="Processing failed"');
    expect(markup).toContain('title="Processed"');
    expect(markup).toContain('title="Compiled session"');
    expect(markup).toContain('title="Awaiting processing"');
    expect(markup).not.toContain('data-slot="badge"');

    expect(markup).toContain(`href="/sessions/recordings/${PROCESSED.sessionId}"`);
    expect(markup).toContain(`href="/sessions/${COMPILED.sessionId}"`);
    expect(markup.match(/<a\b/g)).toHaveLength(2);
    expect(rowMarkup(markup, FAILED.sessionId)).not.toContain('<a ');
    expect(rowMarkup(markup, QUEUED.sessionId)).not.toContain('<a ');
    expect(markup).not.toContain('download=');
    expect(markup).not.toContain('https://example.com/app');

    expect(markup).toContain('&lt;b&gt;Relay session&lt;/b&gt;');
    expect(markup).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(markup).not.toContain('<script>');
  });

  it('shows the normal unified empty state when compiled sessions are configured', () => {
    const markup = render({ sessions: READY });

    expect(markup).toContain('No sessions yet');
    expect(markup).not.toContain('Compiled sessions aren’t set up');
    expect(markup).not.toContain('<ul');
  });

  it('shows the unified skeleton while a first read is in flight', () => {
    const markup = render({ sessions: { status: 'loading', retry: vi.fn() } });

    expect(markup).toContain('Sessions');
    expect(markup).toContain('Loading sessions');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('Couldn’t load sessions');
    expect(markup).not.toContain('No sessions yet');
  });

  it('keeps a separate retry action for each failing read', () => {
    const markup = render({
      sessions: { status: 'error', code: 'unavailable', retry: vi.fn() },
      processedRecordings: { status: 'unavailable' },
      queuedRecordings: { status: 'unavailable' },
    });

    expect(markup).toContain('Couldn’t load sessions');
    expect(markup).toContain('Couldn’t load processed recordings');
    expect(markup).toContain('Couldn’t check queued recordings');
    expect(markup.match(/>Try again</g)).toHaveLength(3);
    expect(markup).not.toContain('No sessions yet');
  });

  it('preserves the compiled-list truncation notice in the unified list', () => {
    const markup = render({
      sessions: {
        status: 'ready',
        data: { sessions: [COMPILED], truncated: true },
        retry: vi.fn(),
      },
    });

    expect(markup).toContain('Showing the most recent sessions.');
    expect(markup).toContain('Older sessions aren’t listed here.');
  });
});
