import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { RecordingFrames } from '@/features/recordings/recording-frames';
import type { RecordingArtifact } from '../../../convex/captures/recordingContract';

const ORG = 'org_1';
const CAP_ID = `cap_${'a'.repeat(24)}`;

function render(artifact: RecordingArtifact): string {
  return renderToStaticMarkup(
    createElement(RecordingFrames, { orgId: ORG, sessionId: CAP_ID, artifact }),
  );
}

describe('selected recording frames', () => {
  it('renders same-origin frame images with captions and narration', () => {
    const markup = render({
      frames: [
        { index: 1, timestampMs: 0, caption: 'Checkout', transcript: 'Click the cart.' },
        { index: 3, timestampMs: 2_500, caption: '', transcript: '' },
      ],
      transcriptAvailable: true,
    });

    expect(markup).toContain('role="region"');
    expect(markup).toContain(`src="/api/recordings/${CAP_ID}/frames/1?workspace=org_1"`);
    expect(markup).toContain(`src="/api/recordings/${CAP_ID}/frames/3?workspace=org_1"`);
    expect(markup).toContain('id="recording-frame-3"');
    expect(markup).toContain('alt="Checkout"');
    expect(markup).toContain('Narration');
    expect(markup).toContain('Click the cart.');
    // The second frame has no aligned excerpt, so only it says so.
    expect(markup.match(/No narration near this screenshot\./g)).toHaveLength(1);
  });

  it('says explicitly when a frame has no nearby narration', () => {
    const markup = render({
      frames: [{ index: 1, timestampMs: 1_000, caption: 'Home', transcript: '' }],
      transcriptAvailable: true,
    });

    expect(markup).toContain('No narration near this screenshot.');
    expect(markup).not.toContain('No recording transcript');
  });

  it('explains a recording with no transcript instead of blaming each frame', () => {
    const markup = render({
      frames: [{ index: 1, timestampMs: 0, caption: '', transcript: 'must not be shown' }],
      transcriptAvailable: false,
    });

    expect(markup).toContain('No recording transcript');
    expect(markup).toContain('processed without narration');
    expect(markup).not.toContain('must not be shown');
    expect(markup).not.toContain('No narration near this screenshot.');
  });

  it('shows an empty state when no frames were selected', () => {
    const markup = render({ frames: [], transcriptAvailable: false });

    expect(markup).toContain('No selected frames');
    expect(markup).toContain('there’s no preview to show');
    expect(markup).not.toContain('<img');
  });

  it('escapes captions and narration as plain text', () => {
    const markup = render({
      frames: [
        {
          index: 1,
          timestampMs: 0,
          caption: '<img src=x onerror=alert(1)>',
          transcript: '<script>alert(2)</script>',
        },
      ],
      transcriptAvailable: true,
    });

    expect(markup).toContain('&lt;script&gt;');
    expect(markup).toContain('&lt;img');
    expect(markup).not.toContain('<script>alert');
    expect(markup).not.toContain('<img src=x');
  });
});
