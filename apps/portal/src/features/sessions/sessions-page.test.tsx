import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import type { SessionList as SessionListDto } from '@/features/sessions/session-contract';
import { SessionsPageView } from '@/features/sessions/sessions-page';
import type { SessionsResource } from '@/features/sessions/use-sessions';

const READY: SessionsResource<SessionListDto> = {
  status: 'ready',
  data: { sessions: [], truncated: false },
  retry: () => undefined,
};

function render(sessions: SessionsResource<SessionListDto>): string {
  return renderToStaticMarkup(
    createElement(SessionsPageView, {
      sessions,
      processedRecordings: createElement('p', null, 'processed-recordings-slot'),
      queuedRecordings: createElement('p', null, 'queued-recordings-slot'),
    }),
  );
}

describe('sessions page composition', () => {
  it('omits the compiled list entirely when the deployment has no compiled reads', () => {
    const markup = render({
      status: 'error',
      code: 'not_configured',
      retry: vi.fn(),
    });

    expect(markup).toContain('Sessions');
    expect(markup).toContain('processed-recordings-slot');
    expect(markup).toContain('queued-recordings-slot');
    expect(markup.indexOf('processed-recordings-slot')).toBeLessThan(
      markup.indexOf('queued-recordings-slot'),
    );
    expect(markup).not.toContain('Compiled sessions');
    expect(markup).not.toContain('Couldn’t load sessions');
    expect(markup).not.toContain('Try again');
  });

  it('keeps the compiled list and its retry when a configured relay fails', () => {
    const markup = render({ status: 'error', code: 'unavailable', retry: vi.fn() });

    expect(markup).toContain('Compiled sessions');
    expect(markup).toContain('Couldn’t load sessions');
    expect(markup).toContain('The connection failed. Try again in a moment.');
    expect(markup).toContain('Try again');
    expect(markup).toContain('queued-recordings-slot');
  });

  it('shows the normal empty compiled list when it is configured', () => {
    const markup = render(READY);

    expect(markup).toContain('Compiled sessions');
    expect(markup).toContain('No sessions yet');
    expect(markup).not.toContain('Compiled sessions aren’t set up');
  });

  it('shows the compiled skeleton while the first read is in flight', () => {
    const markup = render({ status: 'loading', retry: vi.fn() });

    expect(markup).toContain('Compiled sessions');
    expect(markup).not.toContain('Couldn’t load sessions');
  });
});
