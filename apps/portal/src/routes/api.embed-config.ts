import { createFileRoute } from '@tanstack/react-router';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '../../convex/_generated/api';
import { handleEmbedConfigRequest, type EmbedConfigLookupInput } from '@/lib/embed-config';

/**
 * Anonymous public lookup. The publishable key is not authentication: the
 * query matches both the key and the exact normalized browser Origin and
 * returns only public metadata.
 */
async function lookupEmbedConfig({ publicKey, origin }: EmbedConfigLookupInput): Promise<unknown> {
  const deploymentUrl = import.meta.env.VITE_CONVEX_URL;
  if (typeof deploymentUrl !== 'string' || !deploymentUrl.trim()) {
    throw new Error('The Convex deployment URL is not configured.');
  }

  const client = new ConvexHttpClient(deploymentUrl.trim());
  return await client.query(api.embeds.publicConfig, { publicKey, origin });
}

export const Route = createFileRoute('/api/embed-config')({
  server: {
    handlers: {
      GET: ({ request }) => handleEmbedConfigRequest(request, lookupEmbedConfig),
    },
  },
});
