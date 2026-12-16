import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RecordingInteractions } from './recording-interactions';

describe('recorded interactions', () => {
  it('shows ordered actions as text and links only to available frames', () => {
    const markup = renderToStaticMarkup(
      <RecordingInteractions
        actions={[
          { seq: 1, atMs: 1000, action: 'Clicked <Save>', frameIndexes: [3, 3, 8] },
          { seq: 2, atMs: 2000, action: 'Submitted form', frameIndexes: [] },
        ]}
        framePositions={new Map([[3, 2]])}
      />,
    );

    expect(markup).toContain('<ol');
    expect(markup.indexOf('Clicked &lt;Save&gt;')).toBeLessThan(markup.indexOf('Submitted form'));
    expect(markup.match(/href="#recording-frame-3"/g)).toHaveLength(1);
    expect(markup).toContain('Related frame 2');
    expect(markup).not.toContain('recording-frame-8');
  });

  it('explains when there are no recorded actions', () => {
    const markup = renderToStaticMarkup(
      <RecordingInteractions actions={[]} framePositions={new Map()} />,
    );
    expect(markup).toContain('No interactions were recorded.');
  });
});
