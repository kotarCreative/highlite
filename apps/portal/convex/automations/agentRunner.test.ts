import { describe, expect, it } from 'vitest';

import { runAgentStep } from './agentRunner';

const MODEL = 'gpt-test';
const API_KEY = 'sk-agent-test-secret';

function openAiToolCall(callId: string, name: string, args: unknown) {
  return Response.json({
    status: 'completed',
    output: [
      {
        type: 'function_call',
        call_id: callId,
        name,
        arguments: JSON.stringify(args),
      },
    ],
  });
}

function openAiText(text: string) {
  return Response.json({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  });
}

describe('bounded agent step runner', () => {
  it('runs one tool call and returns the bounded final text', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const requests: string[] = [];
    let turn = 0;
    const result = await runAgentStep({
      provider: 'openai',
      instruction: 'Find and attach the relevant frame.',
      text: 'A recording.',
      context: '',
      tools: [
        {
          name: 'agent_tool_1',
          description: 'Write tool attach_frame: Attach a screenshot.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      claimModelTurn: async () => ({ apiKey: API_KEY, model: MODEL }),
      callTool: async (name, args) => {
        calls.push({ name, args });
        return { ok: true, text: JSON.stringify({ id: 'issue-1' }) };
      },
      fetchImpl: async (_url, init) => {
        requests.push(String(init?.body ?? ''));
        turn += 1;
        return turn === 1
          ? openAiToolCall('call_1', 'agent_tool_1', {
              issue: 'issue-1',
              content: '$frame:2:base64',
            })
          : openAiText('Attached the relevant frame.');
      },
    });
    expect(result).toEqual({ ok: true, text: 'Attached the relevant frame.' });
    expect(calls).toEqual([
      {
        name: 'agent_tool_1',
        args: { issue: 'issue-1', content: '$frame:2:base64' },
      },
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain('$frame:<index>:<part>');
    expect(JSON.stringify(requests)).not.toContain(API_KEY);
  });

  it('stops on an uncertain tool failure and never reports success', async () => {
    let providerCalls = 0;
    const result = await runAgentStep({
      provider: 'openai',
      instruction: 'Post the result.',
      text: 'A recording.',
      context: '',
      tools: [
        {
          name: 'agent_tool_1',
          description: 'Write tool post: Post a result.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      claimModelTurn: async () => ({ apiKey: API_KEY, model: MODEL }),
      callTool: async () => ({ ok: false, uncertain: true }),
      fetchImpl: async () => {
        providerCalls += 1;
        return openAiToolCall('call_1', 'agent_tool_1', {});
      },
    });
    expect(result).toEqual({ ok: false, uncertain: true });
    expect(providerCalls).toBe(1);
  });

  it('rejects tools outside the provided list without calling them', async () => {
    let called = false;
    const result = await runAgentStep({
      provider: 'openai',
      instruction: 'Use only the listed tools.',
      text: 'A recording.',
      context: '',
      tools: [
        {
          name: 'agent_tool_1',
          description: 'Read tool lookup: Look something up.',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      claimModelTurn: async () => ({ apiKey: API_KEY, model: MODEL }),
      callTool: async () => {
        called = true;
        return { ok: true, text: 'unexpected' };
      },
      fetchImpl: async () => openAiToolCall('call_1', 'other_tool', {}),
    });
    expect(result).toEqual({ ok: false, uncertain: false });
    expect(called).toBe(false);
  });
});
