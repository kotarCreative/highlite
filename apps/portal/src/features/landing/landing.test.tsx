import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CaptureFlow } from './capture-flow';
import { LandingTrial } from './landing-trial';
import { MarkerPaper } from './marker-paper';

describe('public landing page', () => {
  it('offers a live trial of the real landing page with optional microphone narration', () => {
    const html = renderToStaticMarkup(
      <LandingTrial trialEndpoint="https://trial.example/compile" />,
    );
    expect(html).toContain('Live trial');
    expect(html).toContain('Try Highlite right here');
    expect(html).toContain('Look for Highlite in the bottom-right corner');
    expect(html).toContain('Stop &amp; process');
    expect(html).toContain('choose whether to narrate with your microphone');
    expect(html).not.toContain('Start trial recording');
    expect(html).not.toContain('Selected frames &amp; transcript');
    expect(html).not.toContain('Orbit Analytics');
    expect(html).not.toContain('Sunday Supply');
    expect(html).not.toContain('Fieldnotes');
    expect(html).not.toContain('landing-demo-page');
    expect(html).not.toContain('Demo site');
    expect(html).not.toContain('not configured');
  });

  it('shows a visible setup failure when the trial compiler is missing', () => {
    const html = renderToStaticMarkup(<LandingTrial trialEndpoint="" />);
    expect(html).toContain('Trial compiler is not configured');
    expect(html).not.toContain('Look for Highlite in the bottom-right corner');
  });

  it('offers different instructions for the same recording', () => {
    const html = renderToStaticMarkup(createElement(CaptureFlow));
    expect(html).toContain('Schedule a weekly report email');
    expect(html).toContain('Step-by-step guide');
    expect(html).toContain('Validate a report');
  });

  it('makes the drawing surface available without a separate marker control', () => {
    const html = renderToStaticMarkup(createElement(MarkerPaper, { children: 'Page content' }));
    expect(html).toContain('landing-ink');
    expect(html).toContain('data-drawing="false"');
    expect(html).not.toContain('Marker tools');
  });
});
