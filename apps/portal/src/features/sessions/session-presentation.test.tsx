import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { SessionFrameStrip } from '@/features/sessions/session-frames';
import { SessionCommentsCard, SessionSummaryCard } from '@/features/sessions/session-notes';

function render(element: Parameters<typeof renderToStaticMarkup>[0]): string {
  return renderToStaticMarkup(element);
}

describe('session text presentation', () => {
  it('renders a summary as escaped plain text', () => {
    const markup = render(
      createElement(SessionSummaryCard, {
        summary: '<script>alert(1)</script> & <img src=x onerror=alert(2)>',
      }),
    );

    expect(markup).toContain('&lt;script&gt;');
    expect(markup).toContain('&amp;');
    expect(markup).not.toContain('<script>');
    expect(markup).not.toContain('<img');
  });

  it('renders comments as escaped plain text', () => {
    const markup = render(
      createElement(SessionCommentsCard, {
        comments: 'Line one\n<b>not bold</b>',
      }),
    );

    expect(markup).toContain('Line one');
    expect(markup).toContain('&lt;b&gt;');
    expect(markup).not.toContain('<b>not bold</b>');
  });

  it('omits the comments card when comments are absent or whitespace', () => {
    expect(render(createElement(SessionCommentsCard, {}))).toBe('');
    expect(render(createElement(SessionCommentsCard, { comments: '   \n ' }))).toBe('');
  });

  it('shows a truthful summary fallback', () => {
    const markup = render(createElement(SessionSummaryCard, {}));
    expect(markup).toContain('No summary was included.');
    expect(markup).not.toContain('compiler');
  });
});

describe('session screenshot strip', () => {
  it('renders one native horizontal scroll row with same-origin images', () => {
    const markup = render(
      createElement(SessionFrameStrip, {
        orgId: 'org-1',
        sessionId: 'sess 1',
        frameCount: 3,
      }),
    );

    expect(markup).toContain('role="region"');
    expect(markup).toContain('aria-label="Session screenshots"');
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain('overflow-x-auto');
    expect(markup).toContain('flex');
    expect(markup.match(/<img\b/g)).toHaveLength(3);
    expect(markup).toMatch(/referrerpolicy="no-referrer"/i);
    expect(markup).toContain('/api/sessions/sess%201/frames/1?workspace=org-1');
    expect(markup).toContain('alt="Screenshot 1 of 3"');
    expect(markup).toMatch(/<p[^>]*class="sr-only"[^>]*>Scroll horizontally/);
    expect(markup).not.toContain('<a ');
  });

  it('does not render external links or raw frame URLs as anchors', () => {
    const markup = render(
      createElement(SessionFrameStrip, {
        orgId: 'org-1',
        sessionId: 'sess-1',
        frameCount: 1,
      }),
    );

    expect(markup).not.toContain('href=');
    expect(markup).not.toContain('Scroll horizontally');
  });

  it('shows an empty state when there are no frames', () => {
    const markup = render(
      createElement(SessionFrameStrip, {
        orgId: 'org-1',
        sessionId: 'sess-1',
        frameCount: 0,
      }),
    );

    expect(markup).toContain('No screenshots');
    expect(markup).not.toContain('<img');
  });

  it('renders matching frame narration as escaped plain text', () => {
    const markup = render(
      createElement(SessionFrameStrip, {
        orgId: 'org-1',
        sessionId: 'sess-1',
        frameCount: 3,
        frameNarration: [
          { frame: 1, said: '<b>First</b> & <img src=x onerror=alert(1)>' },
          { frame: 3, said: 'Third frame.' },
        ],
      }),
    );

    expect(markup.match(/Narration/g)).toHaveLength(2);
    expect(markup).toContain('&lt;b&gt;First&lt;/b&gt; &amp; &lt;img');
    expect(markup).toContain('Third frame.');
    expect(markup).not.toContain('<b>First</b>');
    expect(markup).not.toContain('<img src=x');
  });

  it('does not add narration labels for frames without an excerpt', () => {
    const markup = render(
      createElement(SessionFrameStrip, {
        orgId: 'org-1',
        sessionId: 'sess-1',
        frameCount: 2,
      }),
    );

    expect(markup).not.toContain('Narration');
  });
});
