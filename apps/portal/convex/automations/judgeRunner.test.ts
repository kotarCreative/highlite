import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseJudgeDecision, runJudgeWithContext } from './judgeRunner';
import {
  formatJudgeSessionContextTool,
  JUDGE_SESSION_CONTEXT_MAX_CHARS,
  parseJudgeSessionToolCall,
} from './judgeSessionContext';

const ORG = 'org_judge_context';
const ORIGIN = 'https://processor.example.test';
const READ_TOKEN = 'processor-read-token-0123456789';
const WORK_TOKEN = 'processor_work_token_0123456789abcdefghijklmn';
const SIGNING_SECRET = 'capture_signing_secret_0123456789abcdefghijklmnopqrstuvwxyz';
const SESSION = `cap_${'a'.repeat(24)}`;
const API_KEY = 'sk-ant-test-secret';

function stubEnv(): void {
  vi.stubEnv('HIGHLITE_CAPTURE_ORG_ID', ORG);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_ORG_ID', ORG);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_ORIGIN', ORIGIN);
  vi.stubEnv('HIGHLITE_CAPTURE_ARTIFACT_TOKEN', READ_TOKEN);
  vi.stubEnv('HIGHLITE_CAPTURE_PROCESSOR_TOKEN', WORK_TOKEN);
  vi.stubEnv('HIGHLITE_CAPTURE_SIGNING_SECRET', SIGNING_SECRET);
}

function sessionContext(actionCount = 1) {
  return {
    schemaVersion: 1,
    durationMs: 12_000,
    page: { initialUrl: 'https://app.example.test/settings', title: 'Settings' },
    environment: [],
    context: [],
    notes: [],
    limitations: [],
    actions: Array.from({ length: actionCount }, (_, index) => ({
      seq: index + 1,
      atMs: index * 100,
      kind: 'click',
      action: `Clicked button ${index}`,
      frameIndexes: [1],
    })),
    narration: [],
    annotations: [],
    frames: [
      {
        index: 1,
        timestampMs: 1_500,
        caption: 'Clicked Save',
        transcript: 'The save button does nothing.',
      },
    ],
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('judge decision parsing', () => {
  it('accepts bounded multiline Markdown longer than the old 300-character reason cap', () => {
    const reason = `## Summary\n\n1. Open settings.\n\n${'Detail '.repeat(80)}`.trim();
    expect(reason.length).toBeGreaterThan(300);
    expect(parseJudgeDecision(JSON.stringify({ decision: true, reason }))).toEqual({
      decision: true,
      reason,
    });
    expect(
      parseJudgeDecision(JSON.stringify({ decision: true, reason: 'x'.repeat(8_001) })),
    ).toBeNull();
    expect(
      parseJudgeDecision(JSON.stringify({ decision: true, reason: 'bad\u0007control' })),
    ).toBeNull();
  });
});

describe('judge session tools', () => {
  it('strictly parses fixed tool calls', () => {
    expect(
      parseJudgeSessionToolCall('session_context', { section: 'actions', offset: 2, limit: 5 }),
    ).toEqual({ name: 'session_context', args: { section: 'actions', offset: 2, limit: 5 } });
    expect(parseJudgeSessionToolCall('session_frame', { index: 1 })).toEqual({
      name: 'session_frame',
      args: { index: 1 },
    });
    expect(parseJudgeSessionToolCall('session_frame', { index: 0 })).toBeNull();
    expect(parseJudgeSessionToolCall('other', {})).toBeNull();
    expect(
      parseJudgeSessionToolCall('session_context', { section: 'actions', extra: true }),
    ).toBeNull();
  });

  it('paginates large sections within the tool result bound', () => {
    const context = sessionContext(300) as unknown as Parameters<
      typeof formatJudgeSessionContextTool
    >[0];
    const first = JSON.parse(
      formatJudgeSessionContextTool(context, { section: 'actions', offset: 0, limit: 50 }),
    ) as { total: number; offset: number; nextOffset: number | null; items: unknown[] };
    expect(first.total).toBe(300);
    expect(first.offset).toBe(0);
    expect(first.items.length).toBeGreaterThan(0);
    expect(first.nextOffset).toBeGreaterThan(0);
    expect(
      formatJudgeSessionContextTool(context, { section: 'actions', offset: 0, limit: 50 }).length,
    ).toBeLessThanOrEqual(JUDGE_SESSION_CONTEXT_MAX_CHARS + 100);
  });
});

describe('judge runner session context loop', () => {
  it('sends an Anthropic selected screenshot as an image tool result and keeps Markdown reasons', async () => {
    stubEnv();
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const calls: Array<{ url: string; body?: unknown }> = [];
    let providerCalls = 0;
    const fetchImpl = vi.fn(async (input: string, init?: RequestInit) => {
      const body =
        typeof init?.body === 'string' && init.body.startsWith('{')
          ? (JSON.parse(init.body) as unknown)
          : undefined;
      calls.push({ url: input, body });
      if (input.endsWith('/context')) return Response.json(sessionContext());
      if (input.endsWith('/frames/1'))
        return new Response(new Blob([png], { type: 'image/png' }), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      if (input === 'https://api.anthropic.com/v1/messages') {
        if (providerCalls++ === 0) {
          return Response.json({
            content: [
              {
                type: 'tool_use',
                id: 'toolu_1',
                name: 'session_frame',
                input: { index: 1 },
              },
            ],
            stop_reason: 'tool_use',
          });
        }
        return Response.json({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                decision: true,
                reason: '## Summary\n\nThe screenshot shows the missing dialog.',
              }),
            },
          ],
          stop_reason: 'end_turn',
        });
      }
      return new Response(null, { status: 404 });
    });

    const result = await runJudgeWithContext({
      provider: 'anthropic',
      model: 'claude-test',
      instruction: 'Inspect the screenshot and draft issue details.',
      text: 'A recording.',
      context: '',
      apiKey: API_KEY,
      orgId: ORG,
      sessionId: SESSION,
      fetchImpl,
    });
    expect(result).toEqual({
      ok: true,
      decision: {
        decision: true,
        reason: '## Summary\n\nThe screenshot shows the missing dialog.',
      },
    });
    const providerRequests = calls.filter(({ url }) => url.includes('anthropic.com'));
    expect(providerRequests).toHaveLength(2);
    expect(JSON.stringify(providerRequests[1]?.body)).toContain('"type":"image"');
    expect(JSON.stringify(providerRequests[1]?.body)).toContain('"media_type":"image/png"');
    expect(JSON.stringify(providerRequests[1]?.body)).toContain('"tool_result"');
    expect(JSON.stringify(calls)).not.toContain(API_KEY);
  });
});
