import { describe, expect, it } from 'vitest';

import { parseArtifactOrigin, parseRecordingArtifactConfig } from './recordingArtifactConfig';

const ENV = {
  HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'https://processor.example.com',
  HIGHLITE_CAPTURE_ARTIFACT_TOKEN: 'processor-read-token',
  HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: 'org_alpha',
};

describe('processor origin parsing', () => {
  it.each([
    ['https://processor.example.com', 'https://processor.example.com/'],
    ['https://processor.example.com/', 'https://processor.example.com/'],
    ['https://processor.example.com:8443', 'https://processor.example.com:8443/'],
    ['http://127.0.0.1:8787', 'http://127.0.0.1:8787/'],
    ['http://localhost:8787', 'http://localhost:8787/'],
    ['http://[::1]:8787', 'http://[::1]:8787/'],
  ])('accepts bare origin %s', (input, expected) => {
    expect(parseArtifactOrigin(input)?.origin).toBe(new URL(expected).origin);
  });

  it.each([
    '',
    'processor.example.com',
    'ftp://processor.example.com',
    'http://processor.example.com',
    'https://processor.example.com/recordings',
    'https://processor.example.com/recordings/',
    'https://processor.example.com?x=1',
    'https://processor.example.com#frag',
    'https://user:pass@processor.example.com',
    'https://*.example.com',
  ])('rejects unsafe origin %s', (input) => {
    expect(parseArtifactOrigin(input)).toBeNull();
  });
});

describe('artifact reader configuration', () => {
  it('reads all three server-only values', () => {
    const config = parseRecordingArtifactConfig(ENV);

    expect(config).not.toBeNull();
    expect(config?.origin.origin).toBe('https://processor.example.com');
    expect(config?.readToken).toBe('processor-read-token');
    expect(config?.orgId).toBe('org_alpha');
  });

  it.each([
    ['missing origin', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: undefined }],
    ['missing token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: undefined }],
    ['missing org', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: undefined }],
    ['blank token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: '  ' }],
    ['unsafe origin', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: 'http://processor.example.com' }],
    ['bad org shape', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: 'org alpha' }],
    ['control in token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: 'bad\ntoken' }],
    ['oversized token', { ...ENV, HIGHLITE_CAPTURE_ARTIFACT_TOKEN: 'a'.repeat(4_097) }],
  ])('fails closed on %s', (_label, env) => {
    expect(parseRecordingArtifactConfig(env)).toBeNull();
  });

  it('treats an empty environment as unconfigured', () => {
    expect(parseRecordingArtifactConfig({})).toBeNull();
  });
});
