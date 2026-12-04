import { describe, expect, it } from 'vitest';

import { parseRecordingViewerConfig } from './config';

const ENV = {
  HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'https://processor.example.com',
  HIGHLITE_CAPTURE_ARTIFACT_TOKEN: 'processor-read-token',
  HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: 'org_alpha',
};

describe('parseRecordingViewerConfig', () => {
  it('reads all three server-only values with the shared token and org policy', () => {
    const config = parseRecordingViewerConfig(ENV);

    expect(config?.origin.origin).toBe('https://processor.example.com');
    expect(config?.readToken).toBe('processor-read-token');
    expect(config?.orgId).toBe('org_alpha');
  });

  it('accepts a loopback HTTP processor origin for local tests', () => {
    const config = parseRecordingViewerConfig({
      ...ENV,
      HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'http://127.0.0.1:8787',
    });

    expect(config?.origin.origin).toBe('http://127.0.0.1:8787');
  });

  it.each([
    ['missing origin', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: undefined }],
    ['missing token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: undefined }],
    ['missing org', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: undefined }],
    ['blank token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: '  ' }],
    ['unsafe origin', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'http://processor.example.com' }],
    [
      'path in origin',
      {
        ...ENV,
        HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: `${ENV.HIGHLITE_CAPTURE_ARTIFACT_ORIGIN}/recordings`,
      },
    ],
    ['wildcard origin', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'https://*.example.com' }],
    ['bad org shape', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: 'org alpha' }],
    ['control in token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: 'bad\ntoken' }],
    ['oversized token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: 'a'.repeat(4_097) }],
  ])('fails closed on %s', (_label, env) => {
    expect(parseRecordingViewerConfig(env)).toBeNull();
  });

  it('treats an empty environment as unconfigured', () => {
    expect(parseRecordingViewerConfig({})).toBeNull();
  });
});
