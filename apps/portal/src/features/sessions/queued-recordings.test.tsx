import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { ProcessedRecordingsState } from '@/features/recordings/use-processed-recordings';
import { formatBytes, formatSessionDate } from '@/features/sessions/format';
import type { SessionList as SessionListDto } from '@/features/sessions/session-contract';
import {
  buildUnifiedSessionRows,
  filterUnifiedSessionRows,
  UnifiedSessionRows,
  UnifiedSessionsList,
  type UnifiedSessionRow,
} from '@/features/sessions/session-list';
import type { QueuedRecording, QueuedRecordingsState } from '@/features/sessions/queued-recordings';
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

const RECORDING: QueuedRecording = {
  sessionId: 'queued_01',
  createdAt: new Date(2026, 0, 15, 10, 30).getTime(),
  sizeBytes: 2_048,
  status: 'queued',
  metadata: {},
};

const EMPTY_SESSIONS: SessionsResource<SessionListDto> = {
  status: 'ready',
  data: { sessions: [], truncated: false },
  retry: () => undefined,
};

const EMPTY_PROCESSED: ProcessedRecordingsState = {
  status: 'ready',
  recordings: [],
};

const UNCONFIGURED_SESSIONS: SessionsResource<SessionListDto> = {
  status: 'error',
  code: 'not_configured',
  retry: () => undefined,
};

function render(
  state: QueuedRecordingsState,
  sessions: SessionsResource<SessionListDto> = EMPTY_SESSIONS,
): string {
  return renderToStaticMarkup(
    createElement(UnifiedSessionsList, {
      sessions,
      processedRecordings: EMPTY_PROCESSED,
      queuedRecordings: state,
      onRetryProcessedRecordings: () => undefined,
      onRetryQueuedRecordings: () => undefined,
    }),
  );
}

function rowsFor(recordings: readonly QueuedRecording[]) {
  return buildUnifiedSessionRows({
    sessions: EMPTY_SESSIONS,
    processedRecordings: EMPTY_PROCESSED,
    queuedRecordings: { status: 'ready', recordings },
  });
}

function rowIds(rows: readonly UnifiedSessionRow[]): string[] {
  return rows.map((row) =>
    row.kind === 'compiled' ? row.session.sessionId : row.recording.sessionId,
  );
}

function renderRows(rows: ReturnType<typeof buildUnifiedSessionRows>, filter = ''): string {
  return renderToStaticMarkup(
    createElement(UnifiedSessionRows, {
      rows,
      filter,
      onFilterChange: () => undefined,
    }),
  );
}

describe('queued recordings in the unified sessions list', () => {
  it('marks waiting raw sources with a distinct icon-only state indicator', () => {
    const markup = render({ status: 'ready', recordings: [RECORDING] });

    expect(markup).toContain('aria-label="Awaiting processing"');
    expect(markup).toContain('title="Awaiting processing"');
    expect(markup).toContain('sr-only">Awaiting processing</span>');
    expect(markup).not.toContain('data-slot="badge"');
    expect(markup).not.toContain('title="Processed"');
    expect(markup).not.toContain('title="Compiled session"');
    expect(markup).not.toContain('Uploaded recordings awaiting processing');
  });

  it('renders one list item per queued recording', () => {
    const markup = renderRows(rowsFor([RECORDING, { ...RECORDING, sessionId: 'queued_02' }]));

    expect(markup).toContain('<ul role="list"');
    expect(markup.match(/<li\b/g)).toHaveLength(2);
  });

  it('shows the operator-visible session id, date, and size without a source link', () => {
    const markup = render({ status: 'ready', recordings: [RECORDING] });

    expect(markup).toContain('Session ID');
    expect(markup).toContain('queued_01');
    expect(markup).toContain(formatSessionDate(RECORDING.createdAt));
    expect(markup).toContain(formatBytes(RECORDING.sizeBytes));
    expect(markup).not.toContain('<a ');
    expect(markup).not.toContain('href=');
    expect(markup).not.toContain('download=');
  });

  it('escapes session ids and host labels as plain text', () => {
    const markup = render({
      status: 'ready',
      recordings: [
        {
          ...RECORDING,
          sessionId: '<script>alert(1)</script>',
          metadata: {
            user: '<img src=x onerror=alert(1)>',
            env: 'prod & "safe"',
          },
        },
      ],
    });

    expect(markup).toContain('&lt;script&gt;');
    expect(markup).not.toContain('<script>');
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(markup).not.toContain('<img');
    expect(markup).toContain('prod &amp; &quot;safe&quot;');
    expect(markup).not.toContain('href=');
  });

  it('filters generically over label fields and values across unified rows', () => {
    const prod = { ...RECORDING, sessionId: 'prod', metadata: { env: 'production', user: 'sam' } };
    const staging = {
      ...RECORDING,
      sessionId: 'staging',
      metadata: { env: 'staging', user: 'alex' },
    };
    const rows = rowsFor([prod, staging]);

    expect(rowIds(filterUnifiedSessionRows(rows, 'prod'))).toEqual(['prod']);
    expect(rowIds(filterUnifiedSessionRows(rows, 'USER=ALEX'))).toEqual(['staging']);
    expect(filterUnifiedSessionRows(rows, '   ')).toEqual(rows);
    expect(filterUnifiedSessionRows(rows, 'nobody')).toEqual([]);

    const noMatch = renderRows(rows, 'nobody');
    expect(noMatch).toContain('No sessions match this filter');
    expect(noMatch).toContain('Showing 0 of 2 sessions.');
    expect(noMatch).not.toContain('No sessions yet');

    const matching = renderRows(rows, 'alex');
    expect(matching).toContain('alex');
    expect(matching).not.toContain('sam');
    expect(matching).toContain('Showing 1 of 2 sessions.');
  });

  it('keeps queue state out of the unified empty and loading views', () => {
    const empty = render({ status: 'ready', recordings: [] });
    expect(empty).toContain('No sessions yet');
    expect(empty).not.toContain('Awaiting processing');

    const loading = render({ status: 'loading' });
    expect(loading).toContain('Loading sessions');
    expect(loading).toContain('role="status"');
    expect(loading).not.toContain('Awaiting processing');
  });

  it('shows a limited fallback when the queue cannot be read', () => {
    const markup = render({ status: 'unavailable' });

    expect(markup).toContain('Couldn’t check queued recordings');
    expect(markup).toContain('Try again');
  });

  it('owns the empty state when the deployment has no compiled sessions', () => {
    const markup = render({ status: 'ready', recordings: [] }, UNCONFIGURED_SESSIONS);

    expect(markup).toContain('No sessions yet');
    expect(markup).toContain('Stop &amp; upload');
    expect(markup).not.toContain('<a ');
    expect(markup).not.toContain('href=');
  });

  it('announces loading through the unified skeleton when it owns the page', () => {
    const markup = render({ status: 'loading' }, UNCONFIGURED_SESSIONS);

    expect(markup).toContain('Loading sessions');
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('Compiled sessions');
  });

  it('does not promise a compiled list below when there is none', () => {
    const markup = render({ status: 'unavailable' }, UNCONFIGURED_SESSIONS);

    expect(markup).toContain('Couldn’t check queued recordings');
    expect(markup).not.toContain('Compiled sessions are still available below.');
    expect(markup).toContain('Try again');
  });

  it('still lists queued sources when compiled sessions are unavailable', () => {
    const markup = render({ status: 'ready', recordings: [RECORDING] }, UNCONFIGURED_SESSIONS);

    expect(markup).toContain('queued_01');
    expect(markup).toContain('title="Awaiting processing"');
    expect(markup).not.toContain('No sessions yet');
  });
});
