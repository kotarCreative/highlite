import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { formatBytes, formatSessionDate } from '@/features/sessions/format';
import {
  filterQueuedRecordings,
  QueuedRecordingsList,
  QueuedRecordingsSection,
  type QueuedRecording,
  type QueuedRecordingsState,
} from '@/features/sessions/queued-recordings';

const RECORDING: QueuedRecording = {
  sessionId: 'queued_01',
  createdAt: new Date(2026, 0, 15, 10, 30).getTime(),
  sizeBytes: 2_048,
  status: 'queued',
  metadata: {},
};

function render(state: QueuedRecordingsState, compiledSessionsAvailable = true): string {
  return renderToStaticMarkup(
    createElement(QueuedRecordingsSection, {
      state,
      compiledSessionsAvailable,
      onRetry: () => undefined,
    }),
  );
}

function renderList(recordings: readonly QueuedRecording[], filter = ''): string {
  return renderToStaticMarkup(
    createElement(QueuedRecordingsList, {
      recordings,
      filter,
      onFilterChange: () => undefined,
    }),
  );
}

describe('queued recordings presentation', () => {
  it('labels waiting raw sources as distinct from compiled sessions', () => {
    const markup = render({ status: 'ready', recordings: [RECORDING] });

    expect(markup).toContain('Queued recordings');
    expect(markup).toContain('Awaiting processing');
    expect(markup).toContain('They aren’t compiled sessions');
    expect(markup).toContain('no preview or download here');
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

  it('filters generically over label fields and values', () => {
    const prod = { ...RECORDING, sessionId: 'prod', metadata: { env: 'production', user: 'sam' } };
    const staging = {
      ...RECORDING,
      sessionId: 'staging',
      metadata: { env: 'staging', user: 'alex' },
    };
    const recordings = [prod, staging];

    expect(filterQueuedRecordings(recordings, 'prod')).toEqual([prod]);
    expect(filterQueuedRecordings(recordings, 'USER=ALEX')).toEqual([staging]);
    expect(filterQueuedRecordings(recordings, '   ')).toEqual(recordings);
    expect(filterQueuedRecordings(recordings, 'nobody')).toEqual([]);

    const noMatch = renderList(recordings, 'nobody');
    expect(noMatch).toContain('No recordings match this filter');
    expect(noMatch).toContain('Showing 0 of 2 queued recordings.');
    expect(noMatch).not.toContain('No recordings waiting');

    const matching = renderList(recordings, 'alex');
    expect(matching).toContain('alex');
    expect(matching).not.toContain('sam');
    expect(matching).toContain('Showing 1 of 2 queued recordings.');
  });

  it('keeps empty, loading, and disabled queues invisible', () => {
    expect(render({ status: 'loading' })).toBe('');
    expect(render({ status: 'ready', recordings: [] })).toBe('');
  });

  it('shows a limited fallback when the queue cannot be read', () => {
    const markup = render({ status: 'unavailable' });

    expect(markup).toContain('Couldn’t check queued recordings');
    expect(markup).toContain('Compiled sessions are still available below.');
    expect(markup).toContain('Try again');
  });

  it('owns the empty state when the deployment has no compiled sessions', () => {
    const markup = render({ status: 'ready', recordings: [] }, false);

    expect(markup).toContain('Queued recordings');
    expect(markup).toContain('Compiled sessions aren’t set up on this deployment');
    expect(markup).toContain('No recordings waiting');
    expect(markup).toContain('Stop &amp; upload');
    expect(markup).not.toContain('<a ');
    expect(markup).not.toContain('href=');
  });

  it('announces the queue while it loads when it owns the page', () => {
    const markup = render({ status: 'loading' }, false);

    expect(markup).toContain('Queued recordings');
    expect(markup).toContain('Checking queued recordings…');
    expect(markup).toContain('role="status"');
  });

  it('does not promise a compiled list below when there is none', () => {
    const markup = render({ status: 'unavailable' }, false);

    expect(markup).toContain('Couldn’t check queued recordings');
    expect(markup).toContain('The queue couldn’t be read. Try again in a moment.');
    expect(markup).not.toContain('Compiled sessions are still available below.');
    expect(markup).toContain('Try again');
  });

  it('still lists queued sources when compiled sessions are unavailable', () => {
    const markup = render({ status: 'ready', recordings: [RECORDING] }, false);

    expect(markup).toContain('queued_01');
    expect(markup).toContain('Awaiting processing');
    expect(markup).not.toContain('No recordings waiting');
  });
});
