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
    expect(html).toContain('Record this page');
    expect(html).toContain('Annotate the real landing page');
    expect(html).toContain('Start trial recording');
    expect(html).toContain('Stop &amp; process');
    expect(html).toContain('Record microphone narration');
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
    expect(html).toContain('Start trial recording');
  });

  it('offers different instructions for the same recording', () => {
    const html = renderToStaticMarkup(createElement(CaptureFlow));
    expect(html).toContain('Schedule a weekly report email');
    expect(html).toContain('Walkthrough');
    expect(html).toContain('Validate a report');
  });

  it('makes the drawing surface available before opening the marker tools', () => {
    const render = (active: boolean) =>
      renderToStaticMarkup(
        createElement(MarkerPaper, { active, onExit: () => undefined, children: 'Page content' }),
      );
    expect(render(false)).toContain('landing-ink');
    expect(render(false)).not.toContain('Marker tools');
    expect(render(true)).toContain('landing-ink');
    expect(render(true)).toContain('Exit marker');
  });
});
