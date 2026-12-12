import {
  copySessionMetadata,
  removeSessionMetadataValue,
  setSessionMetadataValue,
} from '../../convex/captures/sessionMetadata';

/**
 * Host-page API for the current browser session's labels.
 *
 * The API is installed synchronously while the embed script starts so a host
 * can call it from a later deferred inline script or a DOMContentLoaded
 * handler. `highlite:ready` is an optional convenience event; the API does not
 * depend on it.
 */
export interface HighliteHostApi {
  /** Add or replace one label. Invalid or out-of-bounds input returns false. */
  addVar(key: string, value: string): boolean;
  /** Remove one label. Returns whether a label was present. */
  removeVar(key: string): boolean;
  /** Remove every label, for example after logout or an SPA user change. */
  clearVars(): void;
}

export type HostVarsInstall =
  | {
      status: 'installed' | 'existing';
      api: HighliteHostApi;
      snapshot: () => Record<string, string>;
    }
  | { status: 'conflict' };

const HOST_API_MARKER = '__highliteHostApiV1';
const HOST_STATE_KEY = '__highliteHostVarsV1';
const READY_EVENT = 'highlite:ready';

interface HostSharedState {
  api: HighliteHostApi;
  snapshot: () => Record<string, string>;
}

type HostScope = Record<string, unknown>;

function isHostApi(value: unknown): value is HighliteHostApi {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate[HOST_API_MARKER] === true &&
    typeof candidate.addVar === 'function' &&
    typeof candidate.removeVar === 'function' &&
    typeof candidate.clearVars === 'function'
  );
}

function isSharedState(value: unknown): value is HostSharedState {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return isHostApi(candidate.api) && typeof candidate.snapshot === 'function';
}

function getSharedState(scope: HostScope): HostSharedState | null {
  const state = scope[HOST_STATE_KEY];
  return isSharedState(state) ? state : null;
}

function createSharedState(scope: HostScope): HostSharedState {
  let values: Record<string, string> = {};
  const api: HighliteHostApi = {
    addVar(key: string, value: string): boolean {
      if (typeof key !== 'string' || typeof value !== 'string') return false;
      const next = setSessionMetadataValue(values, key, value);
      if (!next.ok) return false;
      values = next.value;
      return true;
    },
    removeVar(key: string): boolean {
      if (typeof key !== 'string') return false;
      const present = Object.prototype.hasOwnProperty.call(values, key);
      const next = removeSessionMetadataValue(values, key);
      if (!next.ok) return false;
      values = next.value;
      return present;
    },
    clearVars(): void {
      values = {};
    },
  };
  const snapshot = (): Record<string, string> => copySessionMetadata(values);

  const markedApi = api as HighliteHostApi & Record<string, unknown>;
  Object.defineProperty(markedApi, HOST_API_MARKER, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  Object.freeze(markedApi);

  const state: HostSharedState = { api, snapshot };
  Object.defineProperty(scope, HOST_STATE_KEY, {
    value: state,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return state;
}

function announceReady(scope: HostScope): void {
  const target = scope as { dispatchEvent?: (event: Event) => boolean };
  if (typeof target.dispatchEvent !== 'function') return;
  const CustomEventCtor =
    typeof CustomEvent === 'function' ? CustomEvent : (scope.CustomEvent as typeof CustomEvent);
  if (typeof CustomEventCtor !== 'function') return;
  try {
    target.dispatchEvent(new CustomEventCtor(READY_EVENT));
  } catch {
    // An event listener must never prevent the API from being available.
  }
}

/**
 * Install the host API on `globalThis` (or an injected scope in tests).
 *
 * A non-Highlite `window.highlite` value is never replaced. A second execution
 * of the same embed bundle reuses the first API object, so duplicate script
 * tags cannot grow a second store or reset the labels.
 */
export function installHostVars(
  scope: HostScope = globalThis as unknown as HostScope,
): HostVarsInstall {
  const existing = scope.highlite;
  if (existing !== undefined) {
    if (isHostApi(existing)) {
      const state = getSharedState(scope);
      if (state !== null) {
        return { status: 'existing', api: state.api, snapshot: state.snapshot };
      }
      // The object looks like ours but its hidden store is gone. Do not touch
      // the host's current value.
      return { status: 'conflict' };
    }
    return { status: 'conflict' };
  }

  let state = getSharedState(scope);
  const isNew = state === null;
  if (state === null) state = createSharedState(scope);

  try {
    Object.defineProperty(scope, 'highlite', {
      value: state.api,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  } catch {
    return { status: 'conflict' };
  }

  if (isNew) announceReady(scope);
  return { status: isNew ? 'installed' : 'existing', api: state.api, snapshot: state.snapshot };
}
