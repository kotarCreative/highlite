import { describe, expect, it } from 'vitest';

import { sessionsRouteHeaders } from '@/features/sessions/route-headers';

describe('sessions page headers', () => {
  it('makes the private pages uncacheable and referrer-free', () => {
    const headers = sessionsRouteHeaders();

    expect(headers['Cache-Control']).toContain('no-store');
    expect(headers['Cache-Control']).toContain('private');
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['X-Robots-Tag']).toContain('noindex');
    expect(headers['X-Robots-Tag']).toContain('nofollow');
  });
});
