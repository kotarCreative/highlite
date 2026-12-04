/**
 * The single request policy shared by the SDK's deliberate upload paths.
 *
 * `upload()` (relay) and `uploadRaw()` (portal raw source) differ in their
 * response policy, but both send one already-built ZIP with the same browser
 * fetch rules, timeout, and caller-abort bridge. This module owns only that
 * shared transport mechanics. Callers keep bundle, consent, idempotency,
 * header, and byte-limit policy, and they own response interpretation. It
 * never retries, so an attempt maps to exactly one request.
 */

export interface UploadRequest {
  url: string;
  /** Exact headers for this attempt; the transport adds nothing. */
  headers: Record<string, string>;
  body: Blob;
  /** Abort this single attempt after this many milliseconds. */
  timeoutMs: number;
  /** Caller abort, kept live through the response body read. */
  signal?: AbortSignal;
  /** Only set where the destination policy requires it. */
  referrerPolicy?: ReferrerPolicy;
}

/**
 * Sends one upload request and hands the response to `consume` inside the
 * timeout and abort window, so reading the response body cannot outlive them.
 * Errors, including abort errors and timeout aborts, propagate unchanged.
 */
export async function performUpload<T>(
  request: UploadRequest,
  consume: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = typeof AbortController === 'undefined' ? undefined : new AbortController();
  const timeout = controller
    ? window.setTimeout(() => controller.abort(), request.timeoutMs)
    : undefined;
  const onAbort = controller && request.signal ? (): void => controller.abort() : undefined;
  if (onAbort && request.signal) request.signal.addEventListener('abort', onAbort, { once: true });
  const fetchSignal = controller?.signal ?? request.signal;

  try {
    const response = await fetch(request.url, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      mode: 'cors',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      ...(request.referrerPolicy ? { referrerPolicy: request.referrerPolicy } : {}),
      ...(fetchSignal ? { signal: fetchSignal } : {}),
    });
    return await consume(response);
  } finally {
    if (timeout !== undefined) window.clearTimeout(timeout);
    if (onAbort && request.signal) request.signal.removeEventListener('abort', onAbort);
  }
}
