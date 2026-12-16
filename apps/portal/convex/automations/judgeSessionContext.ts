/**
 * On-demand session-context tools available to every judge step.
 *
 * The judge receives bounded caption/narration text automatically. These
 * built-in read-only tools let it pull additional recorded session context
 * through the server-side broker without giving the sandbox filesystem,
 * network, artifact credentials, or MCP grants. Tool output is bounded and
 * paginated; screenshots are returned only for selected frame indexes.
 */

import type {
  SessionContext,
  SessionContextAction,
  SessionContextEntry,
  SessionContextFrame,
  SessionContextNarration,
} from '../captures/sessionContextContract';

export const JUDGE_SESSION_TOOL_NAMES = ['session_context', 'session_frame'] as const;
export type JudgeSessionToolName = (typeof JUDGE_SESSION_TOOL_NAMES)[number];
export const JUDGE_SESSION_CONTEXT_MAX_CHARS = 16_000;
export const JUDGE_SESSION_TOOL_MAX_LIMIT = 50;
export const JUDGE_SESSION_TOOL_DEFAULT_LIMIT = 20;

const SECTIONS = ['overview', 'actions', 'narration', 'context', 'frames'] as const;
export type JudgeSessionContextSection = (typeof SECTIONS)[number];

export type JudgeSessionToolCall =
  | {
      name: 'session_context';
      args: {
        section: JudgeSessionContextSection;
        offset: number;
        limit: number;
      };
    }
  | {
      name: 'session_frame';
      args: { index: number };
    };

export const JUDGE_SESSION_TOOLS = [
  {
    name: 'session_context',
    description:
      'Read the recorded session context. Start with section "overview", then request "actions" for browser/DOM interactions, "narration" for transcript segments, "context" for recorded page/environment entries, or "frames" for selected screenshot metadata. Results are JSON and paginated with offset/limit; continue while nextOffset is non-null.',
    inputSchema: {
      type: 'object',
      properties: {
        section: { type: 'string', enum: [...SECTIONS] },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: JUDGE_SESSION_TOOL_MAX_LIMIT },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'session_frame',
    description:
      'View one selected screenshot from the recording by its one-based frame index. Use it to inspect visual state, layout, or what was actually on screen at a recorded moment. Prefer a frame linked to the relevant action in session_context actions instead of assuming frame 1 is representative. Returns the screenshot image plus frame metadata when available.',
    inputSchema: {
      type: 'object',
      properties: {
        index: { type: 'integer', minimum: 1, maximum: 24 },
      },
      required: ['index'],
      additionalProperties: false,
    },
  },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

export function parseJudgeSessionToolCall(
  name: unknown,
  args: unknown,
): JudgeSessionToolCall | null {
  if (name !== 'session_context' && name !== 'session_frame') return null;
  if (!isRecord(args)) return null;
  if (name === 'session_frame') {
    if (!hasOnlyKeys(args, ['index'])) return null;
    const index = args.index;
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 1 || index > 24) {
      return null;
    }
    return { name, args: { index } };
  }
  if (!hasOnlyKeys(args, ['section', 'offset', 'limit'])) return null;
  const section = args.section;
  if (typeof section !== 'string' || !SECTIONS.includes(section as JudgeSessionContextSection)) {
    return null;
  }
  const offset = args.offset === undefined ? 0 : args.offset;
  const limit = args.limit === undefined ? JUDGE_SESSION_TOOL_DEFAULT_LIMIT : args.limit;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return null;
  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > JUDGE_SESSION_TOOL_MAX_LIMIT
  ) {
    return null;
  }
  return {
    name,
    args: { section: section as JudgeSessionContextSection, offset, limit },
  };
}

function boundedPage<T>(
  items: readonly T[],
  offset: number,
  limit: number,
): { text: string; truncated: boolean } {
  const boundedLimit = Math.min(limit, JUDGE_SESSION_TOOL_MAX_LIMIT);
  const end = Math.min(items.length, offset + boundedLimit);
  let included = end;
  let cutBySize = false;
  while (included > offset) {
    const page = {
      total: items.length,
      offset,
      nextOffset: included < items.length ? included : null,
      items: items.slice(offset, included),
    };
    if (JSON.stringify(page).length <= JUDGE_SESSION_CONTEXT_MAX_CHARS) {
      return { text: JSON.stringify(page), truncated: cutBySize };
    }
    included -= 1;
    cutBySize = true;
  }
  if (offset >= items.length) {
    return {
      text: JSON.stringify({ total: items.length, offset, nextOffset: null, items: [] }),
      truncated: false,
    };
  }
  const page = {
    total: items.length,
    offset,
    nextOffset: offset + 1 < items.length ? offset + 1 : null,
    items: [JSON.stringify(items[offset]).slice(0, 4_000)],
  };
  return { text: JSON.stringify(page), truncated: true };
}

function overviewText(context: SessionContext): string {
  const overview = {
    page: context.page,
    durationMs: context.durationMs,
    ...(context.viewport ? { viewport: context.viewport } : {}),
    notes: context.notes,
    limitations: context.limitations,
    counts: {
      environmentAndPageContext: context.environment.length + context.context.length,
      actions: context.actions.length,
      narration: context.narration.length,
      annotations: context.annotations.length,
      frames: context.frames.length,
    },
    annotations: context.annotations,
    frames: context.frames.map((frame) => ({
      index: frame.index,
      timestampMs: frame.timestampMs,
      caption: frame.caption,
    })),
    next: 'Request session_context sections actions, narration, context, or frames with offset/limit. Use session_frame with a frame index to view its screenshot.',
  };
  const serialized = JSON.stringify(overview);
  if (serialized.length <= JUDGE_SESSION_CONTEXT_MAX_CHARS) {
    return serialized;
  }
  return JSON.stringify({
    page: context.page,
    durationMs: context.durationMs,
    counts: overview.counts,
    truncated: true,
    next: 'Request session_context sections actions, narration, context, or frames with offset/limit. Use session_frame with a frame index to view its screenshot.',
  });
}

function combinedContextEntries(
  context: SessionContext,
): Array<SessionContextEntry & { source: string }> {
  return [
    ...context.environment.map((entry) => ({ source: 'environment', ...entry })),
    ...context.context.map((entry) => ({ source: 'context', ...entry })),
  ];
}

export function formatJudgeSessionContextTool(
  context: SessionContext,
  args: Extract<JudgeSessionToolCall, { name: 'session_context' }>['args'],
): string {
  const { section, offset, limit } = args;
  if (section === 'overview') return overviewText(context);
  if (section === 'actions') {
    const page = boundedPage<SessionContextAction>(context.actions, offset, limit);
    return JSON.stringify({ section, truncated: page.truncated, ...JSON.parse(page.text) });
  }
  if (section === 'narration') {
    const page = boundedPage<SessionContextNarration>(context.narration, offset, limit);
    return JSON.stringify({ section, truncated: page.truncated, ...JSON.parse(page.text) });
  }
  if (section === 'context') {
    const page = boundedPage(combinedContextEntries(context), offset, limit);
    return JSON.stringify({ section, truncated: page.truncated, ...JSON.parse(page.text) });
  }
  const page = boundedPage<SessionContextFrame>(context.frames, offset, limit);
  return JSON.stringify({ section, truncated: page.truncated, ...JSON.parse(page.text) });
}

export function judgeSessionFrameText(
  index: number,
  frame: SessionContextFrame | undefined,
  imageIncluded: boolean,
): string {
  if (!imageIncluded) {
    return JSON.stringify({
      index,
      available: false,
      error: 'The selected screenshot is unavailable for this recording.',
    });
  }
  return JSON.stringify({
    index,
    available: true,
    ...(frame
      ? {
          timestampMs: frame.timestampMs,
          caption: frame.caption,
          ...(frame.transcript ? { transcript: frame.transcript } : {}),
        }
      : {}),
  });
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}
