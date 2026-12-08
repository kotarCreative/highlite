/**
 * Reviewed CodeMode action runner.
 *
 * This is the Dynamic Worker entry for `POST /actions/run`. It is bundled once
 * from `@opencode/codemode` and loaded fresh for every run with
 * `globalOutbound: null`. The only host capability is `env.BROKER`, which has
 * `tool` and `live` but no `model`, no URL, and no credential.
 *
 * The interpreter is a confined JavaScript subset: no imports, `eval`,
 * timers, filesystem, process, or network. Its tools are logical names from the
 * reviewed action; the broker holds the real Convex aliases and enforces
 * read-only. The script source comes from the host's approved catalog, never
 * from the request body or model output.
 */

import { WorkerEntrypoint } from 'cloudflare:workers';
import { CodeMode, Tool, toolError } from '@opencode/codemode';
import { Effect } from 'effect';

import type {
  CodeModeBrokerBinding,
  CodeModeSandboxInput,
  CodeModeSandboxOutcome,
  CodeModeToolDescriptor,
  JudgeResult,
} from '../src/types';

type SandboxEnv = {
  BROKER: CodeModeBrokerBinding;
};

const RESERVED_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  properties: { text: { type: 'string' } },
  required: ['text'],
  additionalProperties: false,
} as const;

function assertToolDescriptor(value: CodeModeToolDescriptor): void {
  if (
    typeof value.name !== 'string' ||
    typeof value.description !== 'string' ||
    typeof value.inputSchema !== 'object' ||
    value.inputSchema === null
  ) {
    throw new Error('invalid tool descriptor');
  }
}

/** Build the nested `tools.*` tree from reviewed logical tool names. */
function buildTools(
  descriptors: CodeModeToolDescriptor[],
  call: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ ok: boolean; text?: string; uncertain?: boolean }>,
  markFailure: (uncertain: boolean) => void,
  judge: (args: { step: string; text: string; context: string }) => Promise<JudgeResult>,
): Record<string, unknown> {
  const root: Record<string, unknown> = {};

  for (const descriptor of descriptors) {
    assertToolDescriptor(descriptor);
    if (descriptor.name === 'agent.judge') {
      const judgeRoot = (root.agent ??= {}) as Record<string, unknown>;
      if (judgeRoot.judge !== undefined) throw new Error('duplicate tool');
      judgeRoot.judge = Tool.make({
        description: descriptor.description,
        input: descriptor.inputSchema as unknown as Tool.JsonSchema,
        output: TOOL_OUTPUT_SCHEMA as unknown as Tool.JsonSchema,
        execute: (args: unknown) => {
          let reported = false;
          const value =
            typeof args === 'object' && args !== null && !Array.isArray(args)
              ? (args as Record<string, unknown>)
              : null;
          if (
            !value ||
            typeof value.step !== 'string' ||
            typeof value.text !== 'string' ||
            typeof value.context !== 'string'
          ) {
            markFailure(false);
            return Effect.fail(toolError('tool_failed'));
          }
          const judgeStep = value.step;
          const judgeText = value.text;
          const judgeContext = value.context;
          return Effect.tryPromise({
            try: async () => {
              const result = await judge({
                step: judgeStep,
                text: judgeText,
                context: judgeContext,
              });
              if (!result.ok) {
                reported = true;
                markFailure(false);
                throw toolError('tool_failed');
              }
              return {
                text: JSON.stringify({
                  decision: result.decision.decision,
                  reason: result.decision.reason,
                }),
              };
            },
            catch: () => {
              if (!reported) markFailure(true);
              return toolError('tool_failed');
            },
          });
        },
      });
      continue;
    }
    const segments = descriptor.name.split('.');
    if (segments.length < 2 || segments.length > 3) throw new Error('invalid tool name');
    if (segments.some((segment) => RESERVED_SEGMENTS.has(segment))) {
      throw new Error('invalid tool name');
    }

    let node = root;
    for (const segment of segments.slice(0, -1)) {
      const next = node[segment];
      if (next === undefined) {
        node[segment] = {};
      } else if (typeof next !== 'object' || next === null || Array.isArray(next)) {
        throw new Error('tool namespace conflict');
      }
      node = node[segment] as Record<string, unknown>;
    }

    const leaf = segments.at(-1)!;
    if (node[leaf] !== undefined) throw new Error('duplicate tool');

    node[leaf] = Tool.make({
      description: descriptor.description,
      input: descriptor.inputSchema as unknown as Tool.JsonSchema,
      output: TOOL_OUTPUT_SCHEMA as unknown as Tool.JsonSchema,
      execute: (args: unknown) => {
        let reported = false;
        return Effect.tryPromise({
          try: async () => {
            const result = await call(descriptor.name, args as Record<string, unknown>);
            if (!result.ok) {
              reported = true;
              markFailure(result.uncertain === true);
              throw toolError('tool_failed');
            }
            return { text: result.text ?? '' };
          },
          catch: () => {
            // A thrown broker/transport failure is conservative; a clean
            // `{ ok: false, uncertain: false }` was already recorded above.
            if (!reported) markFailure(true);
            return toolError('tool_failed');
          },
        });
      },
    });
  }

  return root;
}

export class ScriptRunner extends WorkerEntrypoint<SandboxEnv> {
  async run(input: CodeModeSandboxInput): Promise<CodeModeSandboxOutcome> {
    let toolFailed = false;
    let uncertain = false;
    let tools: Record<string, unknown>;
    try {
      tools = buildTools(
        input.tools,
        (name, args) => this.env.BROKER.tool(name, args),
        (isUncertain) => {
          toolFailed = true;
          if (isUncertain) uncertain = true;
        },
        (args) => this.env.BROKER.judge(args),
      );
    } catch {
      return { ok: false, kind: 'host', uncertain: true, toolCalls: 0 };
    }

    const runtime = CodeMode.make({
      tools: tools as never,
      limits: {
        timeoutMs: input.limits.timeoutMs,
        maxToolCalls: input.limits.maxToolCalls,
        maxOutputBytes: input.limits.maxOutputBytes,
      },
    });

    try {
      const outcome = await Effect.runPromise(
        runtime.execute(input.source, {
          input: input.bindings.input as unknown as CodeMode.DataValue,
        }) as unknown as Effect.Effect<CodeMode.Result>,
      );
      const toolCalls = outcome.toolCalls.length;
      if (outcome.ok) {
        // A caught tool failure still means this deterministic run did not get
        // the data it expected. Never report success.
        if (toolFailed) return { ok: false, kind: 'tool', uncertain, toolCalls };
        // A warning means cleanup or a background call did not finish cleanly.
        // Never report success for it.
        if ((outcome.warnings?.length ?? 0) > 0 || outcome.truncated === true) {
          return { ok: false, kind: 'limit', uncertain: false, toolCalls };
        }
        const status =
          outcome.value &&
          typeof outcome.value === 'object' &&
          !Array.isArray(outcome.value) &&
          typeof (outcome.value as Record<string, unknown>).status === 'string'
            ? ((outcome.value as Record<string, unknown>).status as
                | 'completed'
                | 'skipped'
                | 'failed'
                | 'uncertain'
                | 'stopped')
            : undefined;
        return {
          ok: true,
          toolCalls,
          ...(status === 'completed' ||
          status === 'skipped' ||
          status === 'failed' ||
          status === 'uncertain' ||
          status === 'stopped'
            ? { status }
            : {}),
        };
      }

      const kind =
        outcome.error.kind === 'ToolFailure'
          ? 'tool'
          : outcome.error.kind === 'ToolCallLimitExceeded' ||
              outcome.error.kind === 'TimeoutExceeded'
            ? 'limit'
            : 'script';
      return { ok: false, kind, uncertain, toolCalls };
    } catch {
      return { ok: false, kind: 'host', uncertain: true, toolCalls: 0 };
    }
  }
}
