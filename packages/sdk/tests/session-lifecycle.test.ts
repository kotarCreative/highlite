import { describe, expect, it } from 'vitest';
import { CaptureLifecycle } from '../src/session-lifecycle';

describe('capture lifecycle transitions', () => {
  it('blocks a new attempt only while a capture owns the controller', () => {
    const lifecycle = new CaptureLifecycle();
    expect(() => lifecycle.assertStartAllowed()).not.toThrow();

    const first = lifecycle.beginAttempt();
    expect(lifecycle.state).toBe('starting');
    expect(first.id).toBe(lifecycle.sessionId);
    expect(() => lifecycle.assertStartAllowed()).toThrow(/already running/);

    lifecycle.markRecording();
    expect(() => lifecycle.assertStartAllowed()).toThrow(/already running/);
    lifecycle.beginProcessing();
    expect(() => lifecycle.assertStartAllowed()).toThrow(/already running/);
    lifecycle.markStopped();
    expect(() => lifecycle.assertStartAllowed()).not.toThrow();

    lifecycle.release();
    expect(lifecycle.state).toBe('idle');
    expect(() => lifecycle.assertStartAllowed()).not.toThrow();
    lifecycle.destroy();
    expect(() => lifecycle.assertStartAllowed()).toThrow(/already running/);
  });

  it('gives every recording attempt a new id and invalidates old tokens on release', () => {
    const lifecycle = new CaptureLifecycle();
    const initialId = lifecycle.sessionId;

    const first = lifecycle.beginAttempt();
    expect(first.id).toBe(initialId);
    expect(first.token).toBe(lifecycle.token);
    expect(lifecycle.isCurrent(first.token)).toBe(true);

    lifecycle.markRecording();
    lifecycle.beginProcessing();
    lifecycle.markStopped();
    lifecycle.release();

    expect(lifecycle.state).toBe('idle');
    expect(lifecycle.isCurrent(first.token)).toBe(false);

    // The controller has attempted a capture, so even idle must allocate a new
    // identity for the relay, which dedupes by session id.
    const second = lifecycle.beginAttempt();
    expect(second.id).not.toBe(initialId);
    expect(second.token).not.toBe(first.token);
  });

  it('rejects cancellation during processing and ignores finished controllers', () => {
    const lifecycle = new CaptureLifecycle();
    lifecycle.beginAttempt();
    lifecycle.markRecording();
    lifecycle.beginProcessing();
    expect(() => lifecycle.cancel()).toThrow(/can no longer be cancelled/);

    lifecycle.markStopped();
    expect(lifecycle.cancel()).toEqual({ cancelled: false, wasStarting: false });

    lifecycle.release();
    const starting = lifecycle.beginAttempt();
    expect(lifecycle.cancel()).toEqual({ cancelled: true, wasStarting: true });
    expect(lifecycle.state).toBe('cancelled');
    expect(lifecycle.cancel()).toEqual({ cancelled: false, wasStarting: false });
    expect(lifecycle.isCurrent(starting.token)).toBe(true);

    lifecycle.destroy();
    expect(lifecycle.cancel()).toEqual({ cancelled: false, wasStarting: false });
  });

  it('applies a discard request exactly once at the stopped boundary', () => {
    const lifecycle = new CaptureLifecycle();
    lifecycle.beginAttempt();
    lifecycle.markRecording();
    lifecycle.beginProcessing();

    expect(lifecycle.takeDiscardAfterProcessing()).toBe(false);
    lifecycle.requestDiscardAfterProcessing();
    expect(lifecycle.takeDiscardAfterProcessing()).toBe(true);
    expect(lifecycle.takeDiscardAfterProcessing()).toBe(false);

    lifecycle.requestDiscardAfterProcessing();
    lifecycle.release();
    expect(lifecycle.takeDiscardAfterProcessing()).toBe(false);
  });
});
