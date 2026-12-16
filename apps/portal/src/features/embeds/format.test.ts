import { describe, expect, it } from 'vitest';

import { embedHostname } from '@/features/embeds/format';

describe('embedHostname', () => {
  it('shows the host rendered by a registered origin', () => {
    expect(embedHostname('https://app.example.com')).toBe('app.example.com');
    expect(embedHostname('http://localhost:3000')).toBe('localhost:3000');
    expect(embedHostname('https://*.example.com')).toBe('*.example.com');
  });

  it('falls back to the original value for unexpected input', () => {
    expect(embedHostname('not a url')).toBe('not a url');
  });
});
