import type { HighliteBundle } from '@highlite/core';
import { RAW_CAPTURE_UPLOAD_MAX_BYTES, estimateRawCaptureEntries } from './capture-budget';
import { archiveEntries, buildArchive, createBundleArchive } from './capture-archive';
import { isAbortSignal, isRecord, safeMessage } from './guards';
import { createUploadId } from './ids';
import { performUpload } from './upload-transport';

export interface RelayOptions {
  /** Full URL of the relay ingest endpoint, for example https://relay.example.com/v1/sessions. */
  endpoint: string;
  /** Bearer token. Treat this as a browser-visible ingest capability. */
  token?: string;
  /** Upload automatically after a session stops. Defaults to true when relay is configured. */
  autoUpload?: boolean;
  /** Abort an upload after this many milliseconds. Defaults to 120000. */
  timeoutMs?: number;
}

export interface RelayUploadResult {
  sessionId: string;
  status: string;
  statusUrl?: string;
  bundleUrl?: string;
  summary?: string;
}

/** A small-link upload must not hold the finish control open forever. */
export const RAW_CAPTURE_UPLOAD_TIMEOUT_MS = 120_000;
/** Header chosen by the portal embed for its bounded, opaque session labels. */
export const RAW_CAPTURE_SESSION_METADATA_HEADER = 'X-Highlite-Session-Metadata';
/** The pre-encoded header value must fit a narrow request header. */
export const RAW_CAPTURE_SESSION_METADATA_MAX_LENGTH = 2_048;
/**
 * Versioned marker the portal embed sends after it displays the pre-recording
 * workflow disclosure. The SDK only transports it; it grants nothing.
 */
export const RAW_CAPTURE_WORKFLOW_DISCLOSURE_HEADER = 'X-Highlite-Workflow-Disclosure';
/** A small decimal version literal, not free-form text. */
export const RAW_CAPTURE_WORKFLOW_DISCLOSURE_MAX_LENGTH = 8;

export interface RawCaptureUploadOptions {
  /** Exact, operator-configured `/api/capture-upload` URL. */
  endpoint: string;
  /** Browser-visible ingest-only bearer token. */
  token: string;
  /** Root-level files for this attempt only, when the caller supplies any. */
  extraFiles?: Readonly<Record<string, Blob>>;
  /**
   * Opaque, pre-encoded base64url session-label header. The portal snapshots
   * the host's labels once at a deliberate stop and reuses this exact value on
   * retry. The SDK validates only the transport shape; portal policy owns the
   * label bounds.
   */
  sessionMetadataHeader?: string;
  /**
   * Versioned pre-recording workflow disclosure marker. The caller owns the
   * wording and its display; the SDK validates only the small decimal version
   * shape and forwards it as `X-Highlite-Workflow-Disclosure`. The marker is a
   * consent record, never permission or a credential.
   */
  workflowDisclosureHeader?: string;
  /** Abort this attempt. A retry reuses the same per-capture upload identifier. */
  signal?: AbortSignal;
}

export interface RawCaptureUploadResult {
  sessionId: string;
  status: 'queued';
}

export type RawCaptureUploadErrorCode =
  | 'not_configured'
  | 'invalid_header'
  | 'invalid_signal'
  | 'no_capture'
  | 'aborted'
  | 'released'
  | 'oversized'
  | 'http'
  | 'invalid_response'
  | 'network';

/**
 * A known raw-upload failure with a stable code and an explicit retry hint.
 * `retryable` is advice for a visible manual retry only; the SDK never retries
 * on its own. The per-capture upload id is preserved across safe retries.
 */
export class RawCaptureUploadError extends Error {
  readonly code: RawCaptureUploadErrorCode;
  readonly retryable: boolean;

  constructor(code: RawCaptureUploadErrorCode, message: string, retryable = false) {
    super(message);
    this.name = 'RawCaptureUploadError';
    this.code = code;
    this.retryable = retryable;
  }
}

export interface HighliteUploadOptions {
  /**
   * Root-level files to add to this upload only. Uses the same name and collision
   * rules as `export()`: plain file names at the archive root, no case-insensitive
   * collision with each other, the SDK-generated entries, or any bundle file or
   * directory. Extra files stay out of the bundle, capture manifest, summary, and
   * every other export or upload.
   */
  extraFiles?: Readonly<Record<string, Blob>>;
  /**
   * Abort this upload. Aborting before the archive is built, after it is built
   * but before the request starts, or while the request is in flight rejects the
   * upload and prevents an unsent capture from being delivered.
   */
  signal?: AbortSignal;
}

/**
 * Read-only capture access for one delivery attempt. Delivery owns validation,
 * archive size policy, request policy, idempotency, and response parsing; the
 * controller owns capture state and tells delivery whether the capture is still
 * current after asynchronous ZIP work.
 */
export interface DeliverySource {
  currentRelay(): RelayOptions | undefined;
  currentBundle(): HighliteBundle | undefined;
  currentToken(): number;
  isCurrent(token: number): boolean;
}

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

function rawUploadAbortError(message: string): RawCaptureUploadError {
  const error = new RawCaptureUploadError('aborted', message, false);
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === 'AbortError';
}

/** HTTP failures are retryable only when repeating the idempotent request can help. */
function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

/**
 * The two deliberate delivery paths: the full relay bundle (DEFLATE) and the
 * portal raw source (STORE). Both reject a capture released or replaced during
 * ZIP generation, never retry automatically, and keep relay/raw response policy
 * separate.
 */
export class CaptureDelivery {
  readonly #source: DeliverySource;
  #rawUploadId: string | undefined;

  constructor(source: DeliverySource) {
    this.#source = source;
  }

  /** Forget the per-capture idempotency id when the controller resets a capture. */
  reset(): void {
    this.#rawUploadId = undefined;
  }

  async upload(options: HighliteUploadOptions = {}): Promise<RelayUploadResult> {
    const relay = this.#source.currentRelay();
    if (!relay?.endpoint) throw new Error('Configure relay.endpoint before uploading a session.');
    const signal = options.signal;
    if (signal !== undefined && !isAbortSignal(signal)) {
      throw new TypeError('Highlite upload signal must be an AbortSignal.');
    }
    const bundle = this.#source.currentBundle();
    if (!bundle) throw new Error('Stop Highlite before uploading its bundle.');
    if (signal?.aborted) throw abortError('The Highlite upload was aborted.');

    // A discard, release, or new capture during ZIP creation must not send a
    // capture that is no longer current.
    const sessionToken = this.#source.currentToken();
    const archive = await createBundleArchive(bundle, options.extraFiles);
    if (signal?.aborted) throw abortError('The Highlite upload was aborted.');
    if (!this.#source.isCurrent(sessionToken)) {
      throw abortError('The Highlite capture was released before its upload was sent.');
    }

    return performUpload(
      {
        url: relay.endpoint,
        headers: {
          'Content-Type': 'application/zip',
          ...(relay.token ? { Authorization: `Bearer ${relay.token}` } : {}),
        },
        body: archive,
        timeoutMs: relay.timeoutMs ?? 120_000,
        ...(signal ? { signal } : {}),
      },
      async (response) => {
        const text = await response.text();
        let payload: unknown = {};
        try {
          payload = text ? JSON.parse(text) : {};
        } catch {
          payload = {};
        }
        if (!response.ok) {
          const message =
            isRecord(payload) && typeof payload.error === 'string'
              ? payload.error
              : `HTTP ${response.status}`;
          throw new Error(`Relay upload failed: ${message}`);
        }
        if (
          !isRecord(payload) ||
          typeof payload.sessionId !== 'string' ||
          typeof payload.status !== 'string'
        ) {
          throw new Error('Relay upload failed: the relay returned an unexpected response.');
        }
        return {
          sessionId: payload.sessionId,
          status: payload.status,
          ...(typeof payload.statusUrl === 'string' ? { statusUrl: payload.statusUrl } : {}),
          ...(typeof payload.bundleUrl === 'string' ? { bundleUrl: payload.bundleUrl } : {}),
          ...(typeof payload.summary === 'string' ? { summary: payload.summary } : {}),
        };
      },
    );
  }

  async uploadRaw(options: RawCaptureUploadOptions): Promise<RawCaptureUploadResult> {
    if (typeof options.endpoint !== 'string' || options.endpoint.length === 0) {
      throw new RawCaptureUploadError(
        'not_configured',
        'Configure the raw capture upload endpoint before uploading.',
      );
    }
    if (typeof options.token !== 'string' || options.token.length === 0) {
      throw new RawCaptureUploadError(
        'not_configured',
        'Configure the raw capture upload token before uploading.',
      );
    }
    const sessionMetadataHeader = options.sessionMetadataHeader;
    if (sessionMetadataHeader !== undefined) {
      if (
        typeof sessionMetadataHeader !== 'string' ||
        sessionMetadataHeader.length === 0 ||
        sessionMetadataHeader.length > RAW_CAPTURE_SESSION_METADATA_MAX_LENGTH ||
        !/^[A-Za-z0-9_-]+$/.test(sessionMetadataHeader)
      ) {
        throw new RawCaptureUploadError(
          'invalid_header',
          'The raw capture session metadata header is invalid.',
        );
      }
    }
    const workflowDisclosureHeader = options.workflowDisclosureHeader;
    if (workflowDisclosureHeader !== undefined) {
      if (
        typeof workflowDisclosureHeader !== 'string' ||
        workflowDisclosureHeader.length === 0 ||
        workflowDisclosureHeader.length > RAW_CAPTURE_WORKFLOW_DISCLOSURE_MAX_LENGTH ||
        !/^[1-9][0-9]{0,7}$/.test(workflowDisclosureHeader)
      ) {
        throw new RawCaptureUploadError(
          'invalid_header',
          'The raw capture workflow disclosure header is invalid.',
        );
      }
    }
    const signal = options.signal;
    if (signal !== undefined && !isAbortSignal(signal)) {
      throw new RawCaptureUploadError(
        'invalid_signal',
        'Highlite raw upload signal must be an AbortSignal.',
      );
    }
    const bundle = this.#source.currentBundle();
    if (!bundle) {
      throw new RawCaptureUploadError('no_capture', 'Stop Highlite before uploading its bundle.');
    }
    if (signal?.aborted) throw rawUploadAbortError('The Highlite raw upload was aborted.');

    const sessionToken = this.#source.currentToken();
    const entries = archiveEntries(bundle, options.extraFiles);
    // Refuse a provably oversized STORE archive before spending main-thread time
    // building it. The exact archive check below remains authoritative.
    if (estimateRawCaptureEntries(entries).phase === 'over_limit') {
      throw new RawCaptureUploadError(
        'oversized',
        `The raw capture exceeds the ${RAW_CAPTURE_UPLOAD_MAX_BYTES / (1024 * 1024)} MiB upload limit.`,
      );
    }

    // Source video is already compressed, so STORE avoids needless DEFLATE work on
    // the main thread and keeps the raw bytes unchanged for backend extraction.
    const archive = await buildArchive(entries, 'STORE');
    if (signal?.aborted) throw rawUploadAbortError('The Highlite raw upload was aborted.');
    if (!this.#source.isCurrent(sessionToken)) {
      throw new RawCaptureUploadError(
        'released',
        'The Highlite capture was released before its upload was sent.',
      );
    }
    if (archive.size > RAW_CAPTURE_UPLOAD_MAX_BYTES) {
      throw new RawCaptureUploadError(
        'oversized',
        `The raw capture exceeds the ${RAW_CAPTURE_UPLOAD_MAX_BYTES / (1024 * 1024)} MiB upload limit.`,
      );
    }

    this.#rawUploadId ??= createUploadId();
    const uploadId = this.#rawUploadId;
    try {
      return await performUpload(
        {
          url: options.endpoint,
          headers: {
            'Content-Type': 'application/zip',
            Authorization: `Bearer ${options.token}`,
            'X-Highlite-Upload-Id': uploadId,
            ...(sessionMetadataHeader !== undefined
              ? { [RAW_CAPTURE_SESSION_METADATA_HEADER]: sessionMetadataHeader }
              : {}),
            ...(workflowDisclosureHeader !== undefined
              ? { [RAW_CAPTURE_WORKFLOW_DISCLOSURE_HEADER]: workflowDisclosureHeader }
              : {}),
          },
          body: archive,
          timeoutMs: RAW_CAPTURE_UPLOAD_TIMEOUT_MS,
          ...(signal ? { signal } : {}),
          referrerPolicy: 'no-referrer',
        },
        async (response) => {
          if (!response.ok) {
            throw new RawCaptureUploadError(
              'http',
              `Capture upload failed: HTTP ${response.status}`,
              isRetryableHttpStatus(response.status),
            );
          }
          const text = await response.text();
          let payload: unknown = {};
          try {
            payload = text ? JSON.parse(text) : {};
          } catch {
            throw new RawCaptureUploadError(
              'invalid_response',
              'Capture upload failed: the server returned an unexpected response.',
              true,
            );
          }
          if (
            !isRecord(payload) ||
            typeof payload.sessionId !== 'string' ||
            payload.sessionId.length === 0 ||
            payload.status !== 'queued'
          ) {
            throw new RawCaptureUploadError(
              'invalid_response',
              'Capture upload failed: the server returned an unexpected response.',
              true,
            );
          }
          return { sessionId: payload.sessionId, status: 'queued' as const };
        },
      );
    } catch (error) {
      if (error instanceof RawCaptureUploadError) throw error;
      if (isAbortError(error)) {
        if (signal?.aborted) {
          throw rawUploadAbortError('The Highlite raw upload was aborted.');
        }
        throw new RawCaptureUploadError(
          'network',
          'Capture upload timed out. Try the upload again.',
          true,
        );
      }
      throw new RawCaptureUploadError(
        'network',
        `Capture upload failed: ${safeMessage(error)}`,
        true,
      );
    }
  }
}
