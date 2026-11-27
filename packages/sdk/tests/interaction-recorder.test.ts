import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  InteractionRecorder,
  TEXT_EDIT_IDLE_MS,
  type CoalescedTextEdit,
} from '../src/interaction-recorder';

interface Click {
  id: string;
}

function createRecorder() {
  const clicks: Click[] = [];
  const edits: CoalescedTextEdit[] = [];
  let recording = true;
  const recorder = new InteractionRecorder<object, Click>({
    recordClick: (click) => clicks.push(click),
    recordTextEdit: (edit) => edits.push(edit),
    isRecording: () => recording,
  });
  return {
    recorder,
    clicks,
    edits,
    stop() {
      recording = false;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('InteractionRecorder text edits', () => {
  it('coalesces a burst into one edit after the idle delay', () => {
    const { recorder, edits } = createRecorder();
    recorder.pushTextEdit('field-1', 'r', 10);
    recorder.pushTextEdit('field-1', 're', 20);
    recorder.pushTextEdit('field-1', 'ret', 30);

    expect(edits).toEqual([]);
    vi.advanceTimersByTime(TEXT_EDIT_IDLE_MS - 1);
    expect(edits).toEqual([]);
    vi.advanceTimersByTime(1);

    expect(edits).toEqual([{ key: 'field-1', firstAtMs: 10, lastAtMs: 30, value: 'ret' }]);
  });

  it('resets the idle delay while the user keeps typing', () => {
    const { recorder, edits } = createRecorder();
    recorder.pushTextEdit('field-1', 'a', 10);
    vi.advanceTimersByTime(TEXT_EDIT_IDLE_MS - 1);
    recorder.pushTextEdit('field-1', 'ab', 20);
    vi.advanceTimersByTime(TEXT_EDIT_IDLE_MS - 1);

    expect(edits).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(edits).toEqual([{ key: 'field-1', firstAtMs: 10, lastAtMs: 20, value: 'ab' }]);
  });

  it('commits the previous field immediately when focus moves', () => {
    const { recorder, edits } = createRecorder();
    recorder.pushTextEdit('field-1', 'one', 10);
    recorder.pushTextEdit('field-2', 'two', 20);

    expect(edits).toEqual([{ key: 'field-1', firstAtMs: 10, lastAtMs: 10, value: 'one' }]);
    recorder.flushTextEdit();
    expect(edits).toHaveLength(2);
    expect(edits[1]).toMatchObject({ key: 'field-2', value: 'two' });
  });

  it('flushes pending text before deferring a submit click', () => {
    const { recorder, edits, clicks } = createRecorder();
    recorder.pushTextEdit('field-1', 'query', 10);
    recorder.deferSubmitClick({}, { id: 'search' });

    expect(edits).toHaveLength(1);
    expect(clicks).toEqual([]);
    recorder.clear();
  });

  it('does not record an edit when the capture has stopped', () => {
    const { recorder, edits, stop } = createRecorder();
    recorder.pushTextEdit('field-1', 'pending', 10);
    stop();
    vi.runAllTimers();

    expect(edits).toEqual([]);
  });
});

describe('InteractionRecorder submit clicks', () => {
  it('records a click when no submit event follows', () => {
    const { recorder, clicks } = createRecorder();
    recorder.deferSubmitClick({}, { id: 'save' });

    expect(clicks).toEqual([]);
    vi.runAllTimers();
    expect(clicks).toEqual([{ id: 'save' }]);
  });

  it('drops the click when its own form submits', () => {
    const form = {};
    const { recorder, clicks } = createRecorder();
    recorder.deferSubmitClick(form, { id: 'save' });
    recorder.cancelSubmitClick(form);

    vi.runAllTimers();
    expect(clicks).toEqual([]);
  });

  it('keeps a click when an unrelated form submits', () => {
    const ownForm = {};
    const otherForm = {};
    const { recorder, clicks } = createRecorder();
    recorder.deferSubmitClick(ownForm, { id: 'save' });
    recorder.cancelSubmitClick(otherForm);

    vi.runAllTimers();
    expect(clicks).toEqual([{ id: 'save' }]);
  });

  it('flushes held clicks immediately in click order and never twice', () => {
    const { recorder, clicks } = createRecorder();
    recorder.deferSubmitClick({}, { id: 'one' });
    recorder.deferSubmitClick({}, { id: 'two' });
    recorder.flushSubmitClicks();

    expect(clicks).toEqual([{ id: 'one' }, { id: 'two' }]);
    vi.runAllTimers();
    expect(clicks).toEqual([{ id: 'one' }, { id: 'two' }]);
  });

  it('does not record a held click after the capture stopped', () => {
    const form = {};
    const { recorder, clicks, stop } = createRecorder();
    recorder.deferSubmitClick(form, { id: 'save' });
    stop();
    vi.runAllTimers();

    expect(clicks).toEqual([]);
  });
});

describe('InteractionRecorder cleanup', () => {
  it('clears timers and pending state without recording', () => {
    const { recorder, clicks, edits } = createRecorder();
    recorder.deferSubmitClick({}, { id: 'save' });
    recorder.pushTextEdit('field-1', 'pending', 10);
    recorder.clear();

    vi.runAllTimers();
    expect(clicks).toEqual([]);
    expect(edits).toEqual([]);
  });
});
