import type { FunctionReturnType } from 'convex/server';

import { api } from '@/features/backend/api';

/** Shape of one row returned by `api.embeds.list`. The query itself may return
 * `null` when the signed organization no longer matches the requested one. */
export type EmbedSummary = NonNullable<FunctionReturnType<typeof api.embeds.list>>[number];

export interface EmbedDraft {
  name: string;
  origin: string;
  metadata: Record<string, string>;
}
