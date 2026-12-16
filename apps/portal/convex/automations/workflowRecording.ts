/**
 * Server-only workflow adapter over the private recording artifact reader.
 *
 * The workflow runner needs the recording's captions and narration as source
 * text for the site's configured AI. This module is the only path that turns a
 * processor artifact into that text, and it is deliberately narrow:
 *
 * - configuration must pin exactly the requested organization and carry both
 *   the processor work credential and the separate artifact read credential;
 * - the read reuses the private artifact GET reader (no public URL, no browser
 *   credential, no redirect, bounded JSON);
 * - only the strict artifact DTO's caption and narration strings leave the
 *   adapter. Timestamps, frame and session IDs, host labels, media, and every
 *   credential are dropped;
 * - the concatenated text is bounded by code points *and* UTF-8 bytes, and an
 *   empty or unavailable recording returns `null` instead of empty content.
 *
 * It lives under `convex/lib` so the Convex bundle can read artifacts directly.
 * The portal Worker imports the same reader for its authenticated Sessions
 * view; neither copy parses a different contract.
 */

import { isCaptureSessionId } from '../captures/capturePolicy';
import { readCaptureProcessorConfig } from '../captures/captureConfig';
import { parseRecordingArtifactConfig } from '../captures/recordingArtifactConfig';
import {
  readRecordingArtifact,
  readRecordingContext,
  readRecordingFrame,
  type RecordingFetch,
} from '../captures/recordingArtifacts';
import type { SessionContext } from '../captures/sessionContextContract';

/** Maximum characters of recording text handed to a provider prompt. */
export const WORKFLOW_RECORDING_MAX_CHARACTERS = 12_000;
/** Maximum UTF-8 bytes of recording text handed to a provider prompt. */
export const WORKFLOW_RECORDING_MAX_BYTES = 12_000;
/** Maximum raw PNG bytes a judge screenshot tool call may send to a provider. */
export const WORKFLOW_FRAME_MAX_BYTES = 3 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

export type WorkflowRecordingConfig = {
  /** Bare processor origin parsed from deployment configuration. */
  origin: URL;
  /** Processor artifact read credential; never sent to a browser. */
  readToken: string;
  /** Better Auth organization this deployment pins the processor to. */
  orgId: string;
};

const UTF8 = new TextEncoder();

export function workflowRecordingConfig(orgId: string): WorkflowRecordingConfig | null {
  const artifact = parseRecordingArtifactConfig(process.env);
  const processor = readCaptureProcessorConfig();
  if (artifact === null || processor === null) return null;
  // Both pins must name the requested organization. Anything else is a
  // deployment for a different workspace, so this workflow stays disabled.
  if (artifact.orgId !== orgId || processor.orgId !== orgId) return null;
  // The work credential (jobs, source, outcome) and the artifact read
  // credential must stay independent. A single reused value is a
  // misconfiguration, not a shortcut.
  if (artifact.readToken === processor.processorToken) return null;
  const signingSecret = process.env.HIGHLITE_CAPTURE_SIGNING_SECRET?.trim();
  if (signingSecret !== undefined && signingSecret === artifact.readToken) return null;

  return { origin: artifact.origin, readToken: artifact.readToken, orgId };
}

function characterLength(value: string): number {
  let count = 0;
  for (const _character of value) count += 1;
  return count;
}

/**
 * Take the longest prefix of `value` that fits both limits without splitting a
 * code point. An astral character is either included whole or not at all.
 */
function boundedPrefix(value: string, maxCharacters: number, maxBytes: number): string {
  if (maxCharacters <= 0 || maxBytes <= 0) return '';
  let prefix = '';
  let characters = 0;
  let bytes = 0;
  for (const character of value) {
    const size = UTF8.encode(character).byteLength;
    if (characters + 1 > maxCharacters || bytes + size > maxBytes) break;
    prefix += character;
    characters += 1;
    bytes += size;
  }
  return prefix;
}

/**
 * Join the artifact's caption and narration lines in frame order. Each line is
 * already strict, sanitized plain text from the shared contract; duplicates
 * that repeat the same caption and narration are emitted once.
 */
function recordingText(frames: ReadonlyArray<{ caption: string; transcript: string }>): string {
  const lines: string[] = [];
  for (const frame of frames) {
    for (const candidate of [frame.caption, frame.transcript]) {
      const line = candidate.trim();
      if (line.length === 0) continue;
      if (lines.at(-1) === line) continue;
      lines.push(line);
    }
  }

  let text = '';
  let characters = 0;
  let bytes = 0;
  for (const line of lines) {
    const separator = text.length === 0 ? '' : '\n';
    const separatorCharacters = separator.length;
    const separatorBytes = separator.length;
    if (
      characters + separatorCharacters >= WORKFLOW_RECORDING_MAX_CHARACTERS ||
      bytes + separatorBytes >= WORKFLOW_RECORDING_MAX_BYTES
    ) {
      break;
    }
    const piece = boundedPrefix(
      line,
      WORKFLOW_RECORDING_MAX_CHARACTERS - characters - separatorCharacters,
      WORKFLOW_RECORDING_MAX_BYTES - bytes - separatorBytes,
    );
    if (piece.length === 0) break;
    text += separator + piece;
    characters += separatorCharacters + characterLength(piece);
    bytes += separatorBytes + UTF8.encode(piece).byteLength;
    if (piece.length !== line.length) break;
  }

  return text;
}

/**
 * Read one processed recording as bounded prompt text.
 *
 * Returns `null` when workflow configuration is absent or mismatched, the
 * session shape is invalid, the processor is unavailable, the artifact is
 * malformed, or the recording has no caption/narration text at all. The
 * `fetchImpl` and `timeoutMs` parameters are test seams; production callers
 * pass only the organization and session.
 */
export async function readWorkflowRecording(
  orgId: string,
  sessionId: string,
  fetchImpl: RecordingFetch = (input, init) => globalThis.fetch(input, init),
  timeoutMs?: number,
  allowEmpty = false,
): Promise<string | null> {
  const config = workflowRecordingConfig(orgId);
  if (config === null || !isCaptureSessionId(sessionId)) return null;

  const result = await readRecordingArtifact(config, fetchImpl, sessionId, timeoutMs);
  if (!result.ok) return null;

  const artifact = result.value;
  const text = recordingText([...artifact.frames].sort((left, right) => left.index - right.index));
  if (text.length > 0) return text;
  return allowEmpty ? '' : null;
}

/** Read bounded, sanitized session context for on-demand judge tools. */
export async function readWorkflowSessionContext(
  orgId: string,
  sessionId: string,
  fetchImpl: RecordingFetch = (input, init) => globalThis.fetch(input, init),
  timeoutMs?: number,
): Promise<SessionContext | null> {
  const config = workflowRecordingConfig(orgId);
  if (config === null || !isCaptureSessionId(sessionId)) return null;
  const result = await readRecordingContext(config, fetchImpl, sessionId, timeoutMs);
  return result.ok ? result.value : null;
}

/** Read one selected frame PNG, bounded and signature-checked. */
export async function readWorkflowSessionFrame(
  orgId: string,
  sessionId: string,
  index: number,
  fetchImpl: RecordingFetch = (input, init) => globalThis.fetch(input, init),
): Promise<Uint8Array | null> {
  const config = workflowRecordingConfig(orgId);
  if (config === null || !isCaptureSessionId(sessionId)) return null;
  if (!Number.isSafeInteger(index) || index < 1 || index > 24) return null;
  const result = await readRecordingFrame(config, fetchImpl, sessionId, index, 10_000);
  if (!result.ok) return null;
  const reader = result.value.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > WORKFLOW_FRAME_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  } finally {
    reader.releaseLock();
  }
  if (total < PNG_SIGNATURE.length) return null;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (PNG_SIGNATURE.some((byte, position) => bytes[position] !== byte)) return null;
  return bytes;
}
