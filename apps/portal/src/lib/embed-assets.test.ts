import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const headers = readFileSync(
  fileURLToPath(new URL('../../public/_headers', import.meta.url)),
  'utf8',
);

describe('public embed compiler headers', () => {
  it('serves the fixed wasm asset with wildcard CORS, wasm MIME, and revalidation', () => {
    expect(headers).toContain('/embed/compiler-v2.wasm');
    expect(headers).toContain('Access-Control-Allow-Origin: *');
    expect(headers).toContain('Content-Type: application/wasm');
    expect(headers).toContain('Cache-Control: public, max-age=0, must-revalidate');
    expect(headers).toContain('Cross-Origin-Resource-Policy: cross-origin');
    expect(headers).toContain('X-Content-Type-Options: nosniff');
  });

  it('does not let a stable wasm path pin an old compiler build', () => {
    expect(headers).not.toContain('immutable');
    expect(headers).not.toContain('max-age=31536000');
  });

  it('does not allow credentials or broaden CORS to other embed assets', () => {
    expect(headers).not.toContain('Access-Control-Allow-Credentials');
    expect(headers).not.toContain('/embed/v1.js');
    expect(headers).not.toContain('/embed/v2.js');
    expect(headers.match(/Access-Control-Allow-Origin: \*/g)).toHaveLength(1);
  });
});
