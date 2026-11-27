/**
 * Small observable status value shared by the v2 embed's on-device compiler
 * processor and its review overlay. It is deliberately framework-free: the SDK
 * processor writes the status, the embed UI subscribes, and tests can inspect
 * it directly.
 */

export type EmbedCompilePhase =
  | 'idle'
  | 'starting'
  | 'compiling'
  | 'rendering'
  | 'ready'
  | 'failed';

export interface EmbedCompileStatus {
  phase: EmbedCompilePhase;
  message: string;
}

export const EMBED_COMPILE_MESSAGES = {
  idle: 'The compiler starts only after a capture stops.',
  starting: 'Starting the on-device compiler…',
  compiling: 'Compiling the capture on this device…',
  ready: 'Compiled bundle ready. Download the ZIP to keep it.',
  failed: 'The compiler did not finish. The ZIP is the raw capture, not a compiled bundle.',
} as const;

export function renderingStatus(selectedFrames: number): EmbedCompileStatus {
  const message =
    selectedFrames === 0
      ? 'No keyframes were selected; finishing the bundle…'
      : selectedFrames === 1
        ? 'Rendering the selected frame on this device…'
        : `Rendering ${selectedFrames} selected frames on this device…`;
  return { phase: 'rendering', message };
}

export interface EmbedCompileStatusSource {
  get(): EmbedCompileStatus;
  subscribe(listener: (status: EmbedCompileStatus) => void): () => void;
}

export interface EmbedCompileStatusStore extends EmbedCompileStatusSource {
  set(status: EmbedCompileStatus): void;
}

const INITIAL_STATUS: EmbedCompileStatus = {
  phase: 'idle',
  message: EMBED_COMPILE_MESSAGES.idle,
};

export function createEmbedCompileStatusStore(
  initial: EmbedCompileStatus = INITIAL_STATUS,
): EmbedCompileStatusStore {
  let current = initial;
  const listeners = new Set<(status: EmbedCompileStatus) => void>();

  return {
    get: () => current,
    set(status) {
      current = status;
      const currentListeners = Array.from(listeners);
      for (const listener of currentListeners) {
        try {
          listener(status);
        } catch {
          // A UI listener must never break compilation.
        }
      }
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
