import { api } from '@/features/backend/api';
import { fetchAuthQuery } from '@/lib/auth-server';

import type { RecordingViewerDeps } from './handler';

/**
 * These names are not part of the generated Worker types; declare the local
 * server-only shape here instead of editing generated configuration.
 */
interface RecordingArtifactEnv extends Record<string, string | undefined> {
  HIGHLITE_CAPTURE_ARTIFACT_ORIGIN?: string;
  HIGHLITE_CAPTURE_ARTIFACT_TOKEN?: string;
  HIGHLITE_CAPTURE_ARTIFACT_ORG_ID?: string;
}

/**
 * Worker-side wiring for the processed-recording artifact reader.
 *
 * These are non-VITE runtime settings. They belong on the Worker/SSR runtime
 * (secrets for the token) and never reach the browser bundle. `fetchAuthQuery`
 * is the official same-origin Better Auth bridge; it revalidates the live
 * session, current membership, and the processed row for the pinned
 * organization on every request.
 */
export function createRecordingViewerDeps(): RecordingViewerDeps {
  const env: RecordingArtifactEnv = {
    HIGHLITE_CAPTURE_ARTIFACT_ORIGIN: process.env.HIGHLITE_CAPTURE_ARTIFACT_ORIGIN,
    HIGHLITE_CAPTURE_ARTIFACT_TOKEN: process.env.HIGHLITE_CAPTURE_ARTIFACT_TOKEN,
    HIGHLITE_CAPTURE_ARTIFACT_ORG_ID: process.env.HIGHLITE_CAPTURE_ARTIFACT_ORG_ID,
  };

  return {
    env,
    // Exactly one server-side read credential, with no access to the request's
    // cookie, Origin, or other client headers.
    artifactFetch: (input, init) => globalThis.fetch(input, init),
    checkAccess: (expectedOrgId, sessionId) =>
      fetchAuthQuery(api.captureUploads.canReadProcessed, { expectedOrgId, sessionId }),
  };
}
