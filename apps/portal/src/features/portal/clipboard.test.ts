import { describe, expect, it, vi } from 'vitest';
import { writeClipboardText } from '@/features/portal/clipboard';

interface FakeDocument {
  doc: Document;
  commandCalls: number;
  createdValues: string[];
  removedCount: number;
}

function createFakeDocument(commandResult = true): FakeDocument {
  const state = {
    commandCalls: 0,
    createdValues: [] as string[],
    removedCount: 0,
  };

  const doc = {
    body: {
      append: vi.fn(),
    },
    documentElement: {},
    createElement: () => {
      const textarea = {
        value: '',
        tabIndex: 0,
        style: {} as Record<string, string>,
        setAttribute: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
        remove: () => {
          state.removedCount += 1;
        },
      };
      const originalValue = Object.getOwnPropertyDescriptor(textarea, 'value');
      Object.defineProperty(textarea, 'value', {
        get: () => originalValue?.value ?? '',
        set: (next: string) => {
          state.createdValues.push(next);
          if (originalValue) originalValue.value = next;
        },
      });
      return textarea;
    },
    execCommand: () => {
      state.commandCalls += 1;
      return commandResult;
    },
  } as unknown as Document;

  return {
    doc,
    get commandCalls() {
      return state.commandCalls;
    },
    get createdValues() {
      return state.createdValues;
    },
    get removedCount() {
      return state.removedCount;
    },
  };
}

describe('writeClipboardText', () => {
  it('uses the async Clipboard API when it succeeds', async () => {
    const writeText = vi.fn(async () => {});
    const fake = createFakeDocument();

    await writeClipboardText('hello', {
      clipboard: { writeText },
      document: fake.doc,
    });

    expect(writeText).toHaveBeenCalledWith('hello');
    expect(fake.commandCalls).toBe(0);
  });

  it('falls back to a textarea when the Clipboard API rejects', async () => {
    const writeText = vi.fn(async () => {
      throw new DOMException('Denied', 'NotAllowedError');
    });
    const fake = createFakeDocument();

    await writeClipboardText('hello', {
      clipboard: { writeText },
      document: fake.doc,
    });

    expect(writeText).toHaveBeenCalledWith('hello');
    expect(fake.commandCalls).toBe(1);
    expect(fake.createdValues).toEqual(['hello']);
    expect(fake.removedCount).toBe(1);
  });

  it('falls back when the Clipboard API is unavailable', async () => {
    const fake = createFakeDocument();

    await writeClipboardText('hello', { clipboard: null, document: fake.doc });

    expect(fake.commandCalls).toBe(1);
    expect(fake.removedCount).toBe(1);
  });

  it('rejects when both clipboard paths fail', async () => {
    const fake = createFakeDocument(false);

    await expect(
      writeClipboardText('hello', {
        clipboard: {
          writeText: async () => {
            throw new DOMException('Denied', 'NotAllowedError');
          },
        },
        document: fake.doc,
      }),
    ).rejects.toThrow(/rejected/);

    expect(fake.removedCount).toBe(1);
  });
});
