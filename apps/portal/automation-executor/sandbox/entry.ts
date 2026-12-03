/**
 * Reviewed sandbox entrypoint.
 *
 * This file is bundled by `build.mjs` into a single static ES module and loaded
 * fresh for every run with `globalOutbound: null`. It has no network access and
 * no host environment. Its only capability is `env.BROKER`, whose methods call
 * back into the loader Worker; the broker holds the run id/permit and provider
 * credentials live outside the sandbox.
 *
 * The model's prose and tool arguments are data. Nothing here evaluates model
 * output, loads remote code, or constructs a provider SDK.
 */

import { WorkerEntrypoint } from 'cloudflare:workers';

import { runAutomationModel } from '../../convex/lib/automationModel';
import type { BrokerBinding, SandboxRunInput } from '../src/types';

type SandboxEnv = {
  BROKER: BrokerBinding;
};

export class Sandbox extends WorkerEntrypoint<SandboxEnv> {
  async run(input: SandboxRunInput): Promise<unknown> {
    const requestModel = async (body: Record<string, unknown>): Promise<Response> => {
      try {
        const result = await this.env.BROKER.model(body);
        if (!result.ok) return new Response(null, { status: 502 });
        return new Response(result.body, {
          status: result.status,
          headers: { 'content-type': 'application/json' },
        });
      } catch {
        return new Response(null, { status: 502 });
      }
    };

    return runAutomationModel({
      providerId: input.model.providerId,
      config: input.model.config,
      prompt: input.prompt,
      recordingText: input.recordingText,
      tools: input.tools,
      requestModel,
      callTool: (name, args) => this.env.BROKER.tool(name, args),
      canContinue: async () => (await this.env.BROKER.live()).ok === true,
    });
  }
}
