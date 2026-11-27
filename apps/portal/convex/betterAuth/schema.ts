/**
 * Better Auth component schema with the app-owned member lookup index.
 *
 * `baseSchema.ts` is generated with the installed Better Auth CLI:
 *
 *   pnpm --filter @highlite/portal exec auth generate \
 *     --config convex/betterAuth/auth.ts \
 *     --output convex/betterAuth/baseSchema.ts \
 *     --yes
 *
 * Local-install custom indexes belong in this wrapper, not in the generated
 * file. See
 * https://labs.convex.dev/better-auth/features/local-install#adding-custom-indexes.
 */

import { defineSchema } from 'convex/server';

import { tables as baseTables } from './baseSchema';

export const tables = {
  ...baseTables,
  // The tenant helper resolves one current membership by the exact
  // organization and user pair. A compound index keeps that lookup bounded
  // without scanning every organization the user belongs to.
  member: baseTables.member.index('organizationId_userId', ['organizationId', 'userId']),
};

const schema = defineSchema(tables);

export default schema;
