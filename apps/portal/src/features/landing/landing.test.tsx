import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CaptureFlow } from './capture-flow';
import { DemoBrowser } from './demo-browser';
import { MarkerPaper } from './marker-paper';

describe('public landing page', () => {
  it('labels the interactive examples as demos', () => {
    const html = renderToStaticMarkup(createElement(DemoBrowser));
    expect(html).toContain('Orbit Analytics');
    expect(html).toContain('Dashboard');
    expect(html).toContain('Docs');
    expect(html).toContain('Interactive demo');
    expect(html).toContain('Start demo recording');
  });

  it('offers different instructions for the same recording', () => {
    const html = renderToStaticMarkup(createElement(CaptureFlow));
    expect(html).toContain('Schedule a weekly report email');
    expect(html).toContain('Walkthrough');
    expect(html).toContain('Validate a report');
  });

  it('does not mount the drawing overlay or toolbar until marker mode is enabled', () => {
    const render = (active: boolean) =>
      renderToStaticMarkup(
        createElement(MarkerPaper, { active, onExit: () => undefined, children: 'Page content' }),
      );
    expect(render(false)).not.toContain('landing-ink');
    expect(render(false)).not.toContain('Marker tools');
    expect(render(true)).toContain('landing-ink');
    expect(render(true)).toContain('Exit marker');
  });
});
