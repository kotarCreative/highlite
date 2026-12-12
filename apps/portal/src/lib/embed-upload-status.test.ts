import { describe, expect, it, vi } from 'vitest';
import {
  RAW_CAPTURE_UPLOAD_MAX_BYTES,
  RAW_CAPTURE_UPLOAD_WARNING_BYTES,
  type HighliteBundle,
} from '@highlite/sdk';
import { decodeSessionMetadataHeader } from '../../convex/captures/sessionMetadata';
import {
  createEmbedUploadFlow,
  EMBED_UPLOAD_STATUS_COPY,
  type EmbedUploadController,
  type EmbedUploadState,
} from './embed-upload-status';

type Handler = (payload?: unknown) => void;

function createFakeController() {
  const handlers = new Map<string, Set<Handler>>();
  const calls: Array<{
    options: Parameters<EmbedUploadController['uploadRaw']>[0];
    resolve(value: { sessionId: string; status: 'queued' }): void;
    reject(error?: unknown): void;
  }> = [];
  const discardMock = vi.fn(async () => {});
  const uploadRaw = vi.fn(
    (options: Parameters<EmbedUploadController['uploadRaw']>[0]) =>
      new Promise<{ sessionId: string; status: 'queued' }>((resolve, reject) => {
        calls.push({ options, resolve, reject });
      }),
  );
  const controller: EmbedUploadController = {
    uploadRaw,
    discard: discardMock,
    on(event, handler) {
      const set = handlers.get(event) ?? new Set<Handler>();
      set.add(handler as Handler);
      handlers.set(event, set);
      return controller as never;
    },
    off(event, handler) {
      handlers.get(event)?.delete(handler as Handler);
      return controller as never;
    },
  } as EmbedUploadController;
  return {
    controller,
    uploadRaw,
    discardMock,
    calls,
    emit(event: string, payload?: unknown) {
      for (const handler of handlers.get(event) ?? []) handler(payload);
    },
    handlerCount(event: string) {
      return handlers.get(event)?.size ?? 0;
    },
  };
}

function bundle(withVideo = true, videoBytes = 3): HighliteBundle {
  return {
    manifest: {
      schemaVersion: '0.1.0',
      sessionId: 'session-1',
      createdAt: '2026-11-30T00:00:00.000Z',
      page: { initialUrl: 'https://app.example.com/', title: 'App' },
      durationMs: 1_000,
      timeline: [],
      targets: [],
      annotations: [],
      transcript: [],
      keyframes: [],
      artifacts: withVideo ? { video: 'video.webm' } : {},
      ...(withVideo ? { videoOffsetMs: 0 } : {}),
      captureWarnings: [],
    },
    summary: '# Capture',
    files: withVideo
      ? { 'video.webm': new Blob([new Uint8Array(videoBytes)], { type: 'video/webm' }) }
      : {},
    processing: { kind: 'raw' },
  };
}

const options = {
  endpoint: 'https://project.convex.site/api/capture-upload',
  token: 'A'.repeat(43),
};

describe('createEmbedUploadFlow', () => {
  it('uploads exactly once after the deliberate finish, never during recording or cancel', () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);

    fake.emit('recording-started', { sessionId: 'session-1', microphone: 'disabled' });
    fake.emit('cancelled', { sessionId: 'session-1' });
    fake.emit('processing-started', { sessionId: 'session-1', deliberate: true });
    expect(flow.getState().phase).toBe('preparing');
    expect(flow.getState().visible).toBe(true);
    expect(fake.uploadRaw).not.toHaveBeenCalled();

    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });
    expect(fake.uploadRaw).toHaveBeenCalledTimes(1);
    expect(flow.getState()).toMatchObject({
      visible: true,
      phase: 'uploading',
      message: EMBED_UPLOAD_STATUS_COPY.uploading,
      canRetry: false,
      canDismiss: true,
    });
    expect(fake.calls[0]!.options).toMatchObject({
      endpoint: options.endpoint,
      token: options.token,
    });

    fake.calls[0]!.resolve({ sessionId: 'queued-session', status: 'queued' });
    return vi
      .waitFor(() => expect(flow.getState().phase).toBe('queued'))
      .then(() => {
        expect(flow.getState().message).toBe(EMBED_UPLOAD_STATUS_COPY.queued);
        expect(fake.discardMock).toHaveBeenCalledTimes(1);
      });
  });

  it('snapshots host labels at the deliberate stop and freezes them for retry', async () => {
    const fake = createFakeController();
    let labels: Record<string, string> = { env: 'production', user: 'Zoë ✅' };
    const flow = createEmbedUploadFlow(fake.controller, {
      ...options,
      getSessionMetadata: () => labels,
    });

    fake.emit('recording-stopped', { durationMs: 1_000, deliberate: true });
    labels = { env: 'changed-after-stop' };
    fake.emit('processing-started', { sessionId: 'session-1', deliberate: true });
    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });

    const firstHeader = fake.calls[0]!.options.sessionMetadataHeader;
    expect(decodeSessionMetadataHeader(firstHeader ?? null)).toEqual({
      status: 'ok',
      value: { env: 'production', user: 'Zoë ✅' },
    });

    fake.calls[0]!.reject(new Error('Capture upload failed: HTTP 503'));
    await vi.waitFor(() => expect(flow.getState().phase).toBe('failed'));

    labels = { env: 'changed-again', user: 'different' };
    flow.retry();
    expect(fake.calls[1]!.options.sessionMetadataHeader).toBe(firstHeader);
  });

  it('forwards the versioned workflow disclosure on the upload and its retry', async () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, {
      ...options,
      workflowDisclosureHeader: '1',
    });

    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });
    expect(fake.calls[0]!.options.workflowDisclosureHeader).toBe('1');

    fake.calls[0]!.reject(new Error('Capture upload failed: HTTP 503'));
    await vi.waitFor(() => expect(flow.getState().phase).toBe('failed'));

    flow.retry();
    expect(fake.calls[1]!.options.workflowDisclosureHeader).toBe('1');
  });

  it('omits the workflow disclosure when the embed did not configure it', () => {
    const fake = createFakeController();
    createEmbedUploadFlow(fake.controller, options);
    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });

    expect(fake.calls[0]!.options.workflowDisclosureHeader).toBeUndefined();
  });

  it('ignores a duplicate completion event for the same deliberate stop', () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);
    fake.emit('processing-started', { sessionId: 'session-1', deliberate: true });
    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });
    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });
    expect(fake.uploadRaw).toHaveBeenCalledTimes(1);
    flow.destroy();
  });

  it('surfaces a visible failure and retries only when the user asks', async () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);
    const seen: EmbedUploadState[] = [];
    flow.subscribe((state) => seen.push(state));

    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });
    fake.calls[0]!.reject(new Error('Capture upload failed: HTTP 503'));
    await vi.waitFor(() => expect(flow.getState().phase).toBe('failed'));
    expect(flow.getState()).toMatchObject({
      message: 'Capture upload failed: HTTP 503',
      canRetry: true,
      canDismiss: true,
    });
    expect(fake.uploadRaw).toHaveBeenCalledTimes(1);

    flow.retry();
    expect(fake.uploadRaw).toHaveBeenCalledTimes(2);
    expect(flow.getState().phase).toBe('uploading');

    fake.calls[1]!.resolve({ sessionId: 'queued-session', status: 'queued' });
    await vi.waitFor(() => expect(flow.getState().phase).toBe('queued'));
    expect(seen.some((state) => state.phase === 'failed')).toBe(true);
  });

  it('refuses a provably oversized capture without building or sending it', () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);
    fake.emit('processing-complete', {
      bundle: bundle(true, RAW_CAPTURE_UPLOAD_MAX_BYTES),
      deliberate: true,
    });

    expect(fake.uploadRaw).not.toHaveBeenCalled();
    expect(flow.getState()).toMatchObject({
      phase: 'failed',
      message: EMBED_UPLOAD_STATUS_COPY.oversized,
      canRetry: false,
      canDismiss: true,
    });
    flow.retry();
    expect(fake.uploadRaw).not.toHaveBeenCalled();
  });

  it('shows approaching-limit and video-truncation feedback while uploading', async () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);

    fake.emit('capture-truncated', {
      kind: 'video',
      limit: 'duration',
      message: EMBED_UPLOAD_STATUS_COPY.videoTruncated,
    });
    fake.emit('processing-complete', {
      bundle: bundle(true, RAW_CAPTURE_UPLOAD_WARNING_BYTES),
      deliberate: true,
    });

    expect(flow.getState().phase).toBe('uploading');
    expect(flow.getState().message).toContain(EMBED_UPLOAD_STATUS_COPY.approachingLimit);
    expect(flow.getState().message).toContain(EMBED_UPLOAD_STATUS_COPY.videoTruncated);
    expect(flow.getState().notice).toContain(EMBED_UPLOAD_STATUS_COPY.approachingLimit);

    fake.calls[0]!.resolve({ sessionId: 'queued-session', status: 'queued' });
    await vi.waitFor(() => expect(flow.getState().phase).toBe('queued'));
    expect(flow.getState().message).toContain(EMBED_UPLOAD_STATUS_COPY.approachingLimit);
    expect(flow.getState().notice).toContain(EMBED_UPLOAD_STATUS_COPY.videoTruncated);
  });

  it('honors a typed terminal failure hint and keeps typed retryable failures manual', async () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);

    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });
    fake.calls[0]!.reject(
      Object.assign(new Error('Capture upload failed: HTTP 403'), {
        code: 'http',
        retryable: false,
      }),
    );
    await vi.waitFor(() => expect(flow.getState().phase).toBe('failed'));
    expect(flow.getState()).toMatchObject({ canRetry: false, canDismiss: true });

    flow.retry();
    expect(fake.uploadRaw).toHaveBeenCalledTimes(1);
  });

  it('never uploads a bundle without retained source video and does not offer a retry', () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);
    fake.emit('processing-complete', { bundle: bundle(false), deliberate: true });

    expect(fake.uploadRaw).not.toHaveBeenCalled();
    expect(flow.getState()).toMatchObject({
      phase: 'failed',
      message: EMBED_UPLOAD_STATUS_COPY.missingVideo,
      canRetry: false,
      canDismiss: true,
    });
    flow.retry();
    expect(fake.uploadRaw).not.toHaveBeenCalled();
  });

  it('fails visibly without uploading after a programmatic stop', () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);

    // A host page or lifecycle path can stop capture without the finish
    // control. It may still finish processing, but that is not consent.
    fake.emit('processing-started', { sessionId: 'session-1', deliberate: false });
    expect(flow.getState().visible).toBe(false);

    fake.emit('processing-complete', { bundle: bundle(), deliberate: false });
    expect(fake.uploadRaw).not.toHaveBeenCalled();
    expect(flow.getState()).toMatchObject({
      phase: 'failed',
      message: EMBED_UPLOAD_STATUS_COPY.interrupted,
      canRetry: false,
      canDismiss: true,
    });

    // Neither Retry nor a duplicate completion may turn it into an upload.
    flow.retry();
    fake.emit('processing-complete', { bundle: bundle(), deliberate: false });
    expect(fake.uploadRaw).not.toHaveBeenCalled();
  });

  it('treats a completion without a deliberate flag as an interruption', () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);
    // Fail closed for older or unusual producers that omit the flag.
    fake.emit('processing-complete', { bundle: bundle() });

    expect(fake.uploadRaw).not.toHaveBeenCalled();
    expect(flow.getState()).toMatchObject({
      phase: 'failed',
      message: EMBED_UPLOAD_STATUS_COPY.interrupted,
      canRetry: false,
    });
  });

  it('discards the unuploaded programmatic capture only when dismissed', async () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);
    fake.emit('processing-complete', { bundle: bundle(), deliberate: false });

    expect(fake.discardMock).not.toHaveBeenCalled();
    await flow.dismiss();
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
    expect(flow.getState().visible).toBe(false);
  });

  it('aborts and releases when dismissed during an upload', async () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);
    fake.emit('processing-complete', { bundle: bundle(), deliberate: true });
    const signal = fake.calls[0]!.options.signal;

    await flow.dismiss();
    expect(signal?.aborted).toBe(true);
    expect(fake.discardMock).toHaveBeenCalledTimes(1);
    expect(flow.getState().visible).toBe(false);
  });

  it('resets on a new recording or cancel and removes its listeners on destroy', () => {
    const fake = createFakeController();
    const flow = createEmbedUploadFlow(fake.controller, options);
    fake.emit('processing-started', { sessionId: 'session-1', deliberate: true });
    expect(flow.getState().visible).toBe(true);

    fake.emit('recording-started', { sessionId: 'session-2', microphone: 'disabled' });
    expect(flow.getState()).toMatchObject({ visible: false, phase: 'idle' });

    flow.destroy();
    expect(fake.handlerCount('processing-complete')).toBe(0);
    expect(fake.handlerCount('processing-started')).toBe(0);
    flow.retry();
    expect(fake.uploadRaw).not.toHaveBeenCalled();
  });
});
