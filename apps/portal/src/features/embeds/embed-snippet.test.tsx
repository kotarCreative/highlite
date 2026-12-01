import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { EmbedSnippet } from '@/features/embeds/embed-snippet';

const KEY = `pk_${'a'.repeat(24)}`;
const TOKEN = `s1_${KEY}_${'A'.repeat(43)}`;
const PORTAL = 'https://portal.example.com';
const CONVEX_SITE = 'https://project.convex.site';

interface RenderOverrides {
  portalOrigin?: string | null;
  publicKey?: string;
  installToken?: string | null;
  convexSiteUrl?: string | null;
}

function render(overrides: RenderOverrides = {}): string {
  return renderToStaticMarkup(
    createElement(EmbedSnippet, {
      portalOrigin: PORTAL,
      publicKey: KEY,
      installToken: TOKEN,
      convexSiteUrl: CONVEX_SITE,
      ...overrides,
    }),
  );
}

describe('EmbedSnippet', () => {
  it('shows a ready-to-paste tag with this site capability and nothing to edit', () => {
    const markup = render();

    expect(markup).toContain(
      'data-highlite-upload-endpoint=&quot;https://project.convex.site/api/capture-upload&quot;',
    );
    expect(markup).toContain(`data-highlite-upload-token=&quot;${TOKEN}&quot;`);
    expect(markup).toContain('Ready to paste');
    expect(markup).toContain('Copy snippet');
    expect(markup).toContain('Ask visitors for microphone access when they start recording');
    expect(markup).not.toContain('data-highlite-microphone');
    expect(markup).toContain('already carries this site’s upload capability');
    expect(markup).toContain('Copy it as-is');
    expect(markup).not.toContain('REPLACE_WITH_YOUR_INGEST_TOKEN');
    expect(markup).not.toContain('Replace the ingest token');
    expect(markup).not.toContain('HIGHLITE_CAPTURE_INGEST_TOKEN');
    expect(markup).toContain('Stop &amp; upload');
    expect(markup).not.toContain('Send capture');
    expect(markup).not.toContain('data-highlite-relay-endpoint');
    expect(markup).not.toContain('data-highlite-relay-token');
  });

  it('hides the copy action when this deployment cannot issue a capability', () => {
    const markup = render({ installToken: null });

    expect(markup).toContain('Upload capability unavailable');
    expect(markup).toContain('Upload signing is not configured');
    expect(markup).not.toContain('Copy snippet');
    expect(markup).not.toContain('data-highlite-upload-token');
  });

  it('explains when the public Convex site URL is unavailable', () => {
    const markup = render({ convexSiteUrl: null });

    expect(markup).toContain('Upload endpoint unavailable');
    expect(markup).not.toContain('Copy snippet');
    expect(markup).not.toContain('data-highlite-upload-endpoint');
  });

  it('keeps the existing unsupported-origin state', () => {
    const markup = render({ portalOrigin: 'http://192.168.1.10:3000' });

    expect(markup).toContain('Embed unavailable from this address');
    expect(markup).not.toContain('data-highlite-upload-endpoint');
  });

  it('reports an unusable site key or foreign capability instead of emitting a broken tag', () => {
    for (const overrides of [
      { publicKey: 'not-a-key' },
      { installToken: `s1_pk_${'b'.repeat(24)}_${'A'.repeat(43)}` },
    ]) {
      const markup = render(overrides);
      expect(markup).toContain('Snippet unavailable');
      expect(markup).not.toContain('data-highlite-upload-endpoint');
      expect(markup).not.toContain('Copy snippet');
    }
  });
});
